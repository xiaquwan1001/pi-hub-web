// 排队取回与队列行（platform-intent-r1 B-4，纯函数）：从 DOM 底座 state.js 抽到模型层叶子，
// 渲染层/状态层只调用（A6 模型层 DOM-free，A14 渲染层不得定义与意图表同名的纯函数）。
// 口径逐字照 TUI `restoreQueuedMessagesToEditor`（PLAN r11 D6 冻结口径）。
"use strict";

import { t } from "./i18n.js";

/** `queue` SSE 帧 / `/queue/*` 回包 → `{steering, followUp}` 两个字符串列表（坏形状归一成空）。 */
export function normalizeQueueFrame(raw) {
  const list = (value) => (Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : "")) : []);
  return { steering: list(raw?.steering), followUp: list(raw?.followUp) };
}

/** 排队条总数（会话副标题 `排队 N 条` 同口径）。 */
export function queueCount(queue) {
  const normalized = normalizeQueueFrame(queue);
  return normalized.steering.length + normalized.followUp.length;
}

/** 排队条的行数据：steering 在前、followUp 在后（与 TUI 取回顺序一致），每行带 kind/index 供单条撤回。 */
export function queueRows(queue) {
  const normalized = normalizeQueueFrame(queue);
  return [
    ...normalized.steering.map((text, index) => ({ kind: "steering", index, text })),
    ...normalized.followUp.map((text, index) => ({ kind: "followUp", index, text })),
  ];
}

/** 排队消息附件尾注前缀（与 composer.send 拼进文本、attachments.splitAttachments 剥的是同一个）。 */
const QUEUE_ATTACH_PREFIX = t("attachment.tag");

/**
 * 队列项文本 → `{text, docs}`：剥掉尾部连续的 `[附件] <path>` 行（连同其前空行）并把路径还原成文档附件。
 * 只剥尾部（与 messages 附件卡片同一口径），正文中间的同样文案不动。
 */
export function stripQueuedAttachments(text) {
  const lines = String(text ?? "").split("\n");
  const docs = [];
  let end = lines.length;
  let stripped = false;
  while (end > 0) {
    const line = lines[end - 1].trim();
    if (line === QUEUE_ATTACH_PREFIX || line.startsWith(`${QUEUE_ATTACH_PREFIX} `)) {
      const path = line.slice(QUEUE_ATTACH_PREFIX.length).trim();
      if (path) docs.unshift({ name: path.split(/[\\/]/).filter(Boolean).pop() || path, path });
      end -= 1;
      stripped = true;
      continue;
    }
    if (stripped && line === "") {
      end -= 1;
      continue;
    }
    break;
  }
  return { text: lines.slice(0, end).join("\n"), docs };
}

/** 从登记副本里按文本 FIFO 取一条（返回并移除；没有返回 null）。 */
function takeQueueRecord(pool, text) {
  if (!Array.isArray(pool)) return null;
  const want = String(text ?? "");
  const index = pool.findIndex((record) => String(record?.text ?? "") === want);
  return index >= 0 ? pool.splice(index, 1)[0] : null;
}

/**
 * 「撤回并编辑」的回填计划（逐字照 TUI `restoreQueuedMessagesToEditor`，PLAN r11 D6 冻结口径）：
 * `[steering..., followUp...]` 以空行（`\n\n`）连接，**排在当前草稿之前**；0 条时草稿原样不动。
 * 空/纯空白草稿不产生尾随空行（与 TUI 的 `filter(t => t.trim())` 同义）。
 * 同时把每条队列项尾部的 `[附件] <path>` 尾注剥掉并按顺序收进 `docs`（原附件登记里的图片/文档一并带上，
 * 文本回输入框、附件回附件区，不再让 `[附件]` 文本残留在输入框/跑到附件卡片里）。
 * @param {{steering?:string[], followUp?:string[]}} queue
 * @param {string} [currentText] 当前草稿
 * @param {Array<{text:string, images?:any[], docs?:any[]}>|null} [records] 附件登记副本（缺省无附件）
 */
export function dequeuePlan(queue, currentText = "", records = null) {
  const rawRows = queueRows(queue);
  const draft = typeof currentText === "string" ? currentText : "";
  if (!rawRows.length) return { count: 0, text: draft, images: [], docs: [], rows: [] };
  const pool = Array.isArray(records) ? records.map((record) => ({ ...record, images: [...(record?.images ?? [])], docs: [...(record?.docs ?? [])] })) : [];
  const images = [];
  const docs = [];
  const rows = rawRows.map((row) => {
    const record = takeQueueRecord(pool, row.text);
    const parsed = stripQueuedAttachments(row.text);
    for (const img of record?.images ?? []) images.push(img);
    const seen = new Set();
    for (const doc of [...(record?.docs ?? []), ...parsed.docs]) {
      if (!doc?.path || seen.has(doc.path)) continue;
      seen.add(doc.path);
      docs.push(doc);
    }
    return { ...row, text: parsed.text };
  });
  const queued = rows.map((row) => row.text).join("\n\n");
  const text = [queued, draft].filter((part) => part.trim()).join("\n\n");
  return { count: rawRows.length, text, images, docs, rows };
}
