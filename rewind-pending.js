// 「回滚编辑」的行内编辑态纯判据（dispatch-r12 §1.2e，取代旧 pending + #rewind-chip + 底部草稿回填）。
//
// 用户诉求（2026-12-16 23:00 截图）：用户消息旁 ✎（title「修改」）与回答尾部「回滚」/「撤回本轮」统一进入
// **行内编辑**——点后原地把该条用户气泡变成编辑框（预填原文），点「发送」才同会话 `/tree <entryId>` 回滚并
// 发送编辑后的文本；底部 composer 不再被回填（不再依赖 `#rewind-chip`），普通发送/草稿不受影响。
//
// 这一层是叶子：只放纯函数与文案（`test/web-rewind.mjs` 可直接 node 单测）；DOM 与网络在 `inline-edit.js`。
"use strict";

import { onLocaleChange, t } from "./i18n.js";

/**
 * 流式中拒绝进入/提交行内编辑的文案（与旧守卫一字不差；web-ui / web-rewind 钉着这句）。
 * 生成中 `/tree` 会与正在跑的这一轮抢同一会话，所以只提示不动手。
 * 导出的 `let` 是活绑定：语言切换时由 `onLocaleChange` 刷新（引用方读到当前 locale）。
 */
export let REWIND_BUSY_HINT = t("inline.busyHint");
onLocaleChange(() => {
  REWIND_BUSY_HINT = t("inline.busyHint");
});

/**
 * 在渲染项里按 `entryId` 找回那条 user 提问（发送时回滚的锚点来源）。
 * @param {any[]} items
 * @param {string|null} entryId
 * @returns {any|null}
 */
export function resolveRewindItem(items, entryId) {
  const anchor = String(entryId ?? "");
  if (!anchor || !Array.isArray(items)) return null;
  for (const item of items) {
    if (item?.role === "user" && item.entryId === anchor) return item;
  }
  return null;
}

/**
 * 点 ✎ / 回滚时该干什么（纯函数，无副作用）：
 * - 流式中 ⇒ drop/reason=streaming（提示 REWIND_BUSY_HINT）；
 * - 没有当前会话 ⇒ drop/no_session；
 * - 不是带 entryId 的 user 提问 ⇒ drop/no_entry（老会话/系统消息不可精确定位）；
 * - 同一条已在编辑 ⇒ cancel（再点一次收起，恢复原气泡）；
 * - 否则 start（原地进编辑框，不发请求）。
 * @param {{item?: any, sessionId?: string|null, streaming?: boolean, editingEntryId?: string|null}} input
 * @returns {{action: "start"|"cancel"|"drop", entryId: string|null, item: any, reason?: string}}
 */
export function planInlineEdit(input = {}) {
  const { item = null, sessionId = null, streaming = false, editingEntryId = null } = input ?? {};
  const anchor = String(item?.entryId ?? "");
  if (streaming) return { action: "drop", entryId: anchor || null, item, reason: "streaming" };
  if (!sessionId) return { action: "drop", entryId: anchor || null, item, reason: "no_session" };
  if (!item || item.role !== "user" || !anchor) return { action: "drop", entryId: anchor || null, item, reason: "no_entry" };
  if (editingEntryId && editingEntryId === anchor) return { action: "cancel", entryId: anchor, item };
  return { action: "start", entryId: anchor, item };
}

/**
 * 行内编辑点「发送」时该走哪条路（纯函数，无副作用）：
 * - 流式中 ⇒ blocked（拒绝并提示，编辑框保留）；
 * - 没有会话 / 编辑态不属于当前会话 ⇒ stale（不跨会话回滚）；
 * - 没有 entryId ⇒ no_entry；
 * - 文本为空且没有附件 ⇒ empty（不发送）；
 * - 否则 rewindThenSend（先同会话 `/tree <entryId>`，再在原会话发编辑后文本）。
 * @param {{edit?: object|null, sessionId?: string|null, streaming?: boolean, text?: string, hasAttachments?: boolean}} input
 * @returns {{action: "rewindThenSend"|"blocked"|"stale"|"no_entry"|"empty", entryId: string|null}}
 */
export function planInlineSubmit(input = {}) {
  const { edit = null, sessionId = null, streaming = false, text = "", hasAttachments = false } = input ?? {};
  const anchor = String(edit?.entryId ?? "");
  if (streaming) return { action: "blocked", entryId: anchor || null };
  if (!sessionId || !edit || (edit.sessionId && edit.sessionId !== sessionId)) {
    return { action: "stale", entryId: anchor || null };
  }
  if (!anchor) return { action: "no_entry", entryId: null };
  if (!String(text ?? "").trim() && !hasAttachments) return { action: "empty", entryId: anchor };
  return { action: "rewindThenSend", entryId: anchor };
}
