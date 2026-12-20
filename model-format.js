// 展示文案与数字口径（时长 / token / 上下文窗口 / 会话标题 / 工具卡状态与参数文本）。
// 拆自 web/model.js（1635 行纯函数大杂烩）：这些函数只做「文案 + 数字格式」，无状态、无 DOM。
// 文案走 `i18n.js` 键表（`modelFormat.*`）；数字/百分比/金额/时长小数位走 `locale-format.js`（按 locale 排版）。
"use strict";

import { t } from "./i18n.js";
import { formatCost, formatDecimal, formatPercent } from "./locale-format.js";

/** 毫秒 → 人读时长（`320ms` / `2.4s` / `1m05s`），历史回放与流式同一套口径。 */
export function formatDuration(ms) {
  if (ms === null || ms === undefined || ms === "") return "";
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return "";
  if (v < 1000) return `${Math.round(v)}ms`;
  if (v < 60_000) return `${(v / 1000).toFixed(1)}s`;
  const minutes = Math.floor(v / 60_000);
  const seconds = Math.round((v % 60_000) / 1000);
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

/**
 * 推理强度的标签（`off` → 关 …）。`#thinking-select` 的 option **value 仍是原始 level**，
 * 只换 label，否则 `POST /v1/sessions/:id/thinking` 会收到本地化串。
 */
const THINKING_LEVEL_KEY = {
  off: "modelFormat.thinkingOff",
  minimal: "modelFormat.thinkingMinimal",
  low: "modelFormat.thinkingLow",
  medium: "modelFormat.thinkingMedium",
  high: "modelFormat.thinkingHigh",
  xhigh: "modelFormat.thinkingXHigh",
  max: "modelFormat.thinkingMax",
};

export function thinkingLevelLabel(level) {
  const raw = String(level ?? "");
  const key = THINKING_LEVEL_KEY[raw.trim().toLowerCase()];
  return key ? t(key) : raw;
}

/** 工具卡右侧状态文案：耗时一律带上（只有「完成」看不出这条命令跑了多久）。 */
export function toolStateText(tool, now = Date.now()) {
  const took = formatDuration(tool.durationMs);
  if (tool.isError) return took ? t("modelFormat.toolFailedWith", { took }) : t("modelFormat.toolFailed");
  if (tool.state === "done") return took ? t("modelFormat.toolDoneWith", { took }) : t("modelFormat.toolDone");
  if (tool.state === "running") {
    const elapsed = tool.startedAt ? formatDuration(now - tool.startedAt) : "";
    return elapsed ? t("modelFormat.toolRunningWith", { elapsed }) : t("modelFormat.toolRunning");
  }
  return t("modelFormat.toolQueued");
}

/**
 * 会话标题：`name` → `cwd` 的目录名 → 短 id（8 字符）。
 * 以前直接拿 `sessionId` 当标题，顶栏整行就是一条 UUID（用户截图实测）；完整值放 title 属性。
 */
export function sessionTitle(session, fallbackId = "") {
  const name = String(session?.name ?? "").trim();
  if (name) return name;
  const cwd = String(session?.cwd ?? "").replace(/[/\\]+$/, "");
  const base = cwd.split(/[/\\]/).pop()?.trim();
  if (base) return base;
  const id = String(session?.sessionId ?? fallbackId ?? "");
  return id ? id.slice(0, 8) : "pi hub";
}

/**
 * 上下文窗口 → `1M` / `200k`（每轮用量行里 `216.2k/1M` 的分母）。
 * 与 `formatTokens` 的 `1.00M` 不同：窗口是档位（1M / 200k），不是测量值。
 */
export function formatContextWindow(n) {
  const v = Number(n) || 0;
  if (v <= 0) return "";
  if (v >= 1_000_000) {
    const m = v / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (v >= 1000) {
    const k = v / 1000;
    return `${Number.isInteger(k) ? k : k.toFixed(1)}k`;
  }
  return String(v);
}

/**
 * 每轮用量行里的耗时：一律秒（`3.7s` / `0.3s` / `1m05s`）。
 * 与 `formatDuration` 的唯一区别是**短轮次也归一到秒**（用户口径：整行只出现一种时间单位）。
 */
export function formatTurnSeconds(ms) {
  // null/undefined/空串 = 没这个数据（`Number(null)` 是 0，不先挡掉就会每轮都画一个假的 `0.0s`）
  if (ms === null || ms === undefined || ms === "") return "";
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return "";
  if (v < 60_000) return `${formatDecimal(v / 1000, 1)}s`;
  return formatDuration(v);
}

/**
 * token 数 → `1.60M` / `160.0k` / `980`（脚注与历史回放同一套口径）。
 * M 两位是安卓 `Stats.kt` 的口径（`1.00M / 28.39M`）：同一会话换端看数字不能变。
 */
export function formatTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${formatDecimal(v / 1_000_000, 2)}M`;
  if (v >= 1000) return `${formatDecimal(v / 1000, 1)}k`;
  return String(v);
}

/**
 * 底部用量脚注：同一条信息只出现一次，合成一行（W1-b）。
 * 宽屏 `上下文 16% · 160.0k/1.00M · 速率 100.3 tok/s · 缓存命中 98.2% · $1.235`；
 * 窄屏（<420px，CSS 切）只留 `16% · $1.23`。
 * 四舍五入口径对齐安卓（速率/命中率 1 位、M 两位、成本 3 位），字段名对齐「速率 / 缓存命中」。
 * 字段缺失就整段不画，不编数字；`tokensPerSecond`/`cacheHitRate` 为 null 一律跳过。
 */
export function usageLines(stats, usage) {
  const parts = [];
  const narrow = [];
  const ctx = stats?.contextUsage ?? null;
  if (ctx && Number.isFinite(ctx.percent)) {
    const pct = formatPercent(ctx.percent / 100, 0);
    parts.push(t("modelFormat.usageContext", { pct }));
    narrow.push(pct);
    if (Number.isFinite(ctx.tokens)) {
      const window = Number.isFinite(ctx.contextWindow) ? `/${formatTokens(ctx.contextWindow)}` : "";
      parts.push(`${formatTokens(ctx.tokens)}${window}`);
    }
  } else if (usage?.totalTokens) {
    parts.push(t("modelFormat.usageLocalTotal", { tokens: formatTokens(usage.totalTokens) }));
  }
  const rate = stats?.tokensPerSecond;
  if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
    parts.push(t("modelFormat.usageRate", { rate: formatDecimal(rate, 1) }));
  }
  const hit = stats?.cacheHitRate;
  if (typeof hit === "number" && Number.isFinite(hit)) {
    parts.push(t("modelFormat.usageCacheHit", { hit: formatPercent(hit, 1) }));
  }
  const cost = stats?.cost ?? usage?.cost ?? null;
  if (typeof cost === "number" && cost > 0) {
    parts.push(formatCost(cost, 3));
    narrow.push(formatCost(cost, 2));
  }
  return { full: parts.join(" · "), narrow: narrow.join(" · ") };
}

/**
 * 顶栏用量饼图点亮的格数（0..4），基线 25% / 50% / 75% / 100%。
 * 会话刚开始（无 stats / percent 缺失 / 非法 / 负数）⇒ 0 格，不许按满格画。
 */
export function usagePieLitCount(percent) {
  const p = Number(percent);
  if (!Number.isFinite(p) || p < 25) return 0;
  if (p < 50) return 1;
  if (p < 75) return 2;
  if (p < 100) return 3;
  return 4;
}

/** 参数文本：单键 `command` 直接给命令本体，其余按 JSON 缩进（bash 展开后第一眼就是命令）。 */
export function toolInputText(tool) {
  const args = tool.args;
  if (args === undefined || args === null) return "";
  if (typeof args === "string") return args;
  if (typeof args === "object") {
    const keys = Object.keys(args);
    if (keys.length === 1 && typeof args.command === "string") return args.command;
    try {
      return JSON.stringify(args, null, 2);
    } catch {
      return String(args);
    }
  }
  return String(args);
}
