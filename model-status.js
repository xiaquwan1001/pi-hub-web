// 抽屉会话行的状态语义（双端对齐 A1）：进行中 = 蓝色细环/蓝点，未读 = 每工作区最新一条绿点。
// 为什么单独一个叶子模块：真源是安卓 `Ui.kt#statusBadge()` + `newestIdsByWorkspace()`，
// 这组口径既要给抽屉渲染用、又要在 node 里单测（`test/web-model.mjs`）；`model.js` 已顶到
// 800 行模块门（`test/web-modules.mjs` S2），按「超了就拆域叶子模块」的口径搬出来。
// 只依赖纯叶子 `i18n.js`（两张数据键表）：浏览器与 node 都能直接跑。
"use strict";

import { onLocaleChange, t } from "./i18n.js";

// ---------- peek：会话能不能实时（owner 指针语义；文案与 model.js#peekState 同源） ----------

/** 另一处打开（owner 指针 `mode:"viewer"`）时的输入区提示：只读，发送即接管。
 * 导出的 `let` 是活绑定：`onLocaleChange` 时刷新（引用方读到当前 locale 的文案）。 */
export let PEEK_NOTE_VIEWER = t("model.peekViewer");
/** 桌面正在写（活 `mode:"owner"` 指针、hub 还没 attach）：**能实时跟随**（attach 零 spawn），但本端不是写者。 */
export let PEEK_NOTE_DESKTOP = t("model.peekDesktop");
/** 进程没运行时的提示：这条消息发出去会把 pi 拉起来（不是接管别人的）。 */
export let PEEK_NOTE_IDLE = t("model.peekIdle");
onLocaleChange(() => {
  PEEK_NOTE_VIEWER = t("model.peekViewer");
  PEEK_NOTE_DESKTOP = t("model.peekDesktop");
  PEEK_NOTE_IDLE = t("model.peekIdle");
});

/**
 * 抽屉会话行的状态标记（网页版的「进行中 / 完成未读」）：
 * - `streaming`：live 且状态 ∈ starting/running/thinking/compacting ⇒ 蓝色细环转圈
 *   （与安卓 `Ui.kt#statusBadge()` 的 SPINNER 同表；`starting` 是两轮之间的瞬态，漏了会让行首空一下）；
 *   **安卓规则 1 的一比一对应**：`lastStatus == "running"` 不看 `live`/`status` 也算进行中
 *   （`src/server.mjs#rowLastStatus()` 在 `isStreaming/isCompacting` 为真而 `status` 还是 `idle` 时
 *   就写 `lastStatus = "running"`，漏了这条会出现「安卓在转圈、web 整行无标记」）。
 * - `unread`：**单行的**「更新晚于本机已读」事实。抽屉**不直接**用它上色：绿点口径是
 *   「每个工作区最新一条已完成未读」，由 `newestUnreadIdsByWorkspace()` 收窄后才画
 *   （安卓同一条：`newestIdsByWorkspace()` 归一，旧会话不追溯）。
 *
 * 已读时间戳只存 localStorage（`pihub.readAt`）：跨设备不一致是可接受的，
 * 服务端没有「谁读过」的口径，也不该为这个加接口。
 */
/**
 * 判活细粒度状态（dispatch-r12 U4；契约口径见 PLAN §1.2，服务端 `parked` 布尔只在 idle+parked 时为 true）：
 *   active   = 正在干活（streaming/compacting/status ∈ running|thinking|compacting）⇒ 永不判「待唤醒」；
 *   parked   = 非 active 且 pi-auto 说有待唤醒（keepAlive/timers/bg）；
 *   inactive = 非 active 且可回收（或旧服务端 contract 不可用）。
 * 旧服务端只有 `parked` 布尔：这里统一归一到三态，新字段缺失时按布尔兼容派生。
 */
export const LIVENESS_STATES = ["active", "parked", "inactive"];

/** 行是否「正在干活」（与 sessionIndicator 同一张表 + 服务端 isStreaming/isCompacting）。 */
export function rowIsBusy(row) {
  const status = String(row?.status ?? "").trim().toLowerCase();
  const last = String(row?.lastStatus ?? "").trim().toLowerCase();
  const live = Boolean(row?.live);
  return (
    row?.isStreaming === true ||
    row?.isCompacting === true ||
    (live && ["starting", "running", "thinking", "compacting"].includes(status)) ||
    last === "running"
  );
}

/**
 * 行的 liveness（`active` | `parked` | `inactive`；非 live 行返回 null）：
 * 1) 正在干活（rowIsBusy）一律 `active` —— 陈旧 `parked:true` 绝不让运行中会话显示「待唤醒」（U4 的 bug）；
 * 2) 反之用服务端给的 `liveness`（只认三个合法值）；
 * 3) 旧服务端只有 `parked` 布尔：true → `parked`，其余 → `inactive`。
 * @param {any} row 行/live 快照项（[`/v1/sessions` 行、`session_live` 帧、`live_sessions` 项）
 * @returns {"active"|"parked"|"inactive"|null}
 */
export function liveLivenessOf(row) {
  if (!row || typeof row !== "object") return null;
  if (row.live === false || row.live == null) {
    // 非 live 行：没有 liveness 语义（除非显式给了一个合法值，仍以 live 为准）
    if (row.live == null && LIVENESS_STATES.includes(String(row.liveness ?? "").trim().toLowerCase())) {
      return String(row.liveness).trim().toLowerCase();
    }
    return null;
  }
  if (rowIsBusy(row)) return "active";
  const explicit = String(row.liveness ?? "").trim().toLowerCase();
  if (LIVENESS_STATES.includes(explicit)) return explicit;
  return row.parked === true ? "parked" : "inactive";
}

/**
 * 抽屉行状态徽标的文字（单一真源：`drawer.js` 整表渲染与 `live-status.js` 增量 patch 共用，不再各写一份）：
 * 生成中/active ⇒「生成中」（优先，不管 parked）；idle+parked ⇒「待唤醒」；其余 live（含 inactive）⇒「运行中」；
 * 非 live：会话带 `inactive:true`（会话级不活跃标记，dispatch-r12 U1）⇒「不活跃」；否则是调用方给的时间文案（`time`）。
 * @param {any} row 会话行
 * @param {{streaming?: boolean, time?: string}} [opts] `streaming` = `sessionIndicator().streaming`
 * @returns {string}
 */
export function sessionBadgeText(row, { streaming = false, time = "" } = {}) {
  if (streaming) return t("modelStatus.generating");
  if (row?.live) {
    const liveness = liveLivenessOf(row);
    if (liveness === "active") return t("modelStatus.generating");
    if (liveness === "parked") return t("modelStatus.parked");
    return t("modelStatus.running");
  }
  if (row?.inactive === true) return t("modelStatus.inactive");
  return time ?? "";
}

export function sessionIndicator(row, { readAtMs = 0, isCurrent = false } = {}) {
  const status = String(row?.status ?? "").trim().toLowerCase();
  const last = String(row?.lastStatus ?? "").trim().toLowerCase();
  const live = Boolean(row?.live);
  const streaming = (live && ["starting", "running", "thinking", "compacting"].includes(status)) || last === "running";
  const updated = Date.parse(row?.updatedAt ?? "");
  const seen = Number(readAtMs) || 0;
  const unread = !streaming && !isCurrent && Number.isFinite(updated) && updated > seen;
  return { streaming, unread };
}

/**
 * 「已完成」三态：`lastStatus` 缺失/空（老服务端不报这个字段）与 `done` 都算完成；
 * `running`/`error`/`aborted` 都不算（对齐安卓 `statusBadge()` 的 `last == null || last == "done"`）。
 */
function isCompletedRow(row) {
  const last = String(row?.lastStatus ?? "").trim().toLowerCase();
  return last === "" || last === "done";
}

/**
 * 每个工作区**最新一条已完成未读**会话的 id 集合（抽屉绿点的唯一口径）。
 *
 * 与安卓 `Ui.kt#newestIdsByWorkspace()` + `statusBadge()` 同义：绿点不追溯——同工作区里更旧的那些
 * 即使未读也不给绿（用户 R2），这样「有新东西」不会被历史噪声长期点亮。判定链：
 * 1. 组内按 `updatedAt` 取最大者（同值取 id 字典序最小 ⇒ 与输入顺序无关）；
 * 2. 该条不是当前会话、不是进行中（`sessionIndicator().streaming`）、`lastStatus` 是完成态；
 * 3. `updatedAt` 晚于本机已读时间戳。
 *
 * @param {Array<{rows?:Array<any>}>} groups 抽屉分组（`drawer.js#groupSessions` 的产物，只读 `rows`）
 * @param {{readAtMs?:Record<string,number>|Map<string,number>|((id:string)=>number), currentId?:string|null}} [opts]
 *   `readAtMs` = 已读时间戳映射（就是 localStorage `pihub.readAt`：会话 id → 毫秒）
 * @returns {Set<string>}
 */
export function newestUnreadIdsByWorkspace(groups, { readAtMs = {}, currentId = null } = {}) {
  const out = new Set();
  const readOf = (id) => {
    let v;
    if (typeof readAtMs === "function") v = readAtMs(id);
    else if (readAtMs instanceof Map) v = readAtMs.get(id);
    else v = readAtMs?.[id];
    return Number(v) || 0;
  };
  const ms = (row) => Date.parse(row?.updatedAt ?? "");
  for (const group of Array.isArray(groups) ? groups : []) {
    const rows = Array.isArray(group?.rows) ? group.rows : [];
    let newest = null;
    for (const row of rows) {
      if (!row || typeof row !== "object" || !row.id) continue;
      const at = ms(row);
      if (!Number.isFinite(at)) continue;
      if (!newest) {
        newest = row;
        continue;
      }
      const prev = ms(newest);
      if (at > prev || (at === prev && String(row.id) < String(newest.id))) newest = row;
    }
    if (!newest || newest.id === currentId) continue;
    if (!isCompletedRow(newest)) continue;
    if (sessionIndicator(newest).streaming) continue;
    if (ms(newest) > readOf(newest.id)) out.add(newest.id);
  }
  return out;
}

/**
 * 一键已读的时间戳表（platform-intent-r1 B-9，纯函数）：与安卓 `Api.kt#withAllReadAt` 同口径。
 * 对每条会话写入 `max(nowMs, 该会话 updatedMs, 旧已读时间)`（旧值不倒退）；空 id 忽略；
 * 列表之外的旧条目原样保留。`updatedMs` 缺失/非法按 0 处理 ⇒ 结果回落到 nowMs（或旧值）。
 * 会话项可带 `updatedAtMs`（跨端夹具/安卓口径）、`updatedMs` 或 ISO 字符串 `updatedAt`（`/v1/sessions` 行）。
 * 返回新对象，不改入参。
 * @param {Record<string, number>} map 旧已读时间戳表（localStorage `pihub.readAt`）
 * @param {Array<{id?:string, updatedAtMs?:number, updatedMs?:number, updatedAt?:string}>} sessions 会话行
 * @param {number} nowMs 当前毫秒时间戳
 * @returns {Record<string, number>}
 */
/**
 * 未读定期清理（B-15 U9：0/1/7/30 天；0=不清理）：保留 `nowMs - days*86400000` 之后的已读时间戳，
 * 返回新表（不改入参）；坏值/空表原样归一成空对象。
 * @param {Record<string, number>} map 已读时间戳表（localStorage `pihub.readAt`）
 * @param {number} [nowMs]
 * @param {number} [days]
 * @returns {Record<string, number>}
 */
export function pruneReadAt(map, nowMs = Date.now(), days = 0) {
  const source = map && typeof map === "object" && !Array.isArray(map) ? map : {};
  const n = Number(days);
  if (!(n > 0)) return { ...source };
  const cutoff = Number(nowMs) - n * 86_400_000;
  const out = {};
  for (const [id, ts] of Object.entries(source)) {
    const at = Number(ts);
    if (Number.isFinite(at) && at >= cutoff) out[id] = at;
  }
  return out;
}

export function allReadAt(map, sessions, nowMs) {
  const next = { ...(map && typeof map === "object" && !Array.isArray(map) ? map : {}) };
  const nowRaw = Number(nowMs);
  const now = Number.isFinite(nowRaw) ? nowRaw : 0;
  const updatedOf = (row) => {
    if (!row || typeof row !== "object") return 0;
    const pick = row.updatedAtMs ?? row.updatedMs;
    if (pick !== undefined) {
      const raw = Number(pick);
      return Number.isFinite(raw) ? raw : 0;
    }
    const parsed = Date.parse(row.updatedAt ?? "");
    return Number.isFinite(parsed) ? parsed : 0;
  };
  for (const row of Array.isArray(sessions) ? sessions : []) {
    const key = String(row?.id ?? "").trim();
    if (!key) continue;
    const prevRaw = Number(next[key]);
    const prev = Number.isFinite(prevRaw) ? prevRaw : 0;
    next[key] = Math.max(now, updatedOf(row), prev);
  }
  return next;
}
