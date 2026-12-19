// 交互动作与菜单：气泡长按菜单、锚定菜单定位器、抽屉与侧栏开合、工作区删除。

import { $, isWideScreen, LONG_PRESS_MS, state, store, STORE_KEYS, unstore } from "./state.js";
import { api, showError, toast } from "./net.js";
import { captureScrollAnchor, restoreScrollAnchor } from "./timeline.js";
import {
  applyProcessFolded,
  loadSessions,
  postWorkspaceInactive,
  processFoldedNow,
  renderDrawer,
  saveWorkspaceGroups,
  syncProcessFoldLabel,
} from "./sessions.js";
import { resetToEmptyView } from "./session-delete.js";
import { endpointPath } from "./protocol-path.js";
import { getLocale, t } from "./i18n.js";
import { forkSession, renameSession, resetSessionView } from "./actions.js";
import { cancelInlineEdit, startInlineEdit } from "./inline-edit.js";
// D11（dispatch-r14 W-MULTI）：消息菜单「选择此轮」→ 轮次多选态；工具条/预览面板绑定在这里接入（app.js 不动）。
import { bindSelection, startTurnSelection } from "./selection.js";
// drawer.js 的行单击回调由 app.js 从 dialogs 取（app.js 撞 400 行门，不新增 import 行）。
export { toggleSessionSelection } from "./selection.js";
import { turnKeyOfItem } from "./selection-model.js";
// B-8：桌面快捷键匹配的唯一判据在模型层纯函数里（这里只按返回值分派）。
import { HOTKEY_ACTIONS, hotkeyAction } from "./model-hotkeys.js";
// dispatch-r14 W-PIN：固定工作区（本地 prefs 有序列表，纯逻辑/文案在 pins.js）。
import { pinSessionMenuLabel, pinWorkspaceMenuLabel, serializePinned, togglePinned } from "./pins.js";
import { markOpsOperatorDenied, opsIsOperatorKnown, probeOpsOperator } from "./ops-panel.js";
import {
  createWorkspaceGroup,
  deleteWorkspaceGroup,
  groupOfWorkspace,
  moveWorkspaceGroup,
  moveWorkspaceToGroup,
  renameWorkspaceGroup,
} from "./workspace-groups.js";
import {
  inactiveMenuLabel,
  menuPlacement,
  mergeSessionPages,
  normalizeWorkspacePath,
  olderSessionsQuery,
  speechText,
  toggleCollapsedGroup,
  turnUsageText,
  workspaceIsInactive,
} from "./model.js";

// ---------- 气泡上下文菜单 ----------
// 鼠标右键 / 触摸长按 ≥LONG_PRESS_MS 在**指针坐标**画一个 position:fixed 的小菜单（不是顶层页面、不是底栏 sheet）；
// pointerdown 到菜单外 / 窗口 blur / Escape / 消息区滚动 即销毁（W1-a）。
const LONG_PRESS_MOVE_PX = 10;

/** @type {{el: HTMLElement, hideTimer: number}|null} */
const ctxMenu = { el: null, forItem: null };

/** 当前朗读中的消息项（SpeechSynthesis 全屏只允许一条；再点同一项就是停止）。 */

function ensureCtxMenu() {
  if (ctxMenu.el) return ctxMenu.el;
  const menu = document.createElement("div");
  menu.id = "ctx-menu";
  menu.className = "ctx-menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  menu.addEventListener("pointerdown", (event) => event.stopPropagation());
  menu.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-act]");
    if (!btn || !ctxMenu.forItem) return;
    runMsgAction(btn.dataset.act, ctxMenu.forItem);
    closeCtxMenu();
  });
  document.body.append(menu);
  ctxMenu.el = menu;
  return menu;
}

function msgMenuItems(item) {
  // 文案对齐安卓（`messageMenuActions`）：复制全文 / 朗读 / 分叉会话 / 回滚 / 用量统计 / 选择此轮
  const items = [{ act: "copy", label: t("dialogs.copyAll") }];
  if (item.role === "assistant") {
    const speaking = state.speakingItem === item;
    items.push({ act: "speak", label: speaking ? t("dialogs.speakStop") : t("dialogs.speak") });
    items.push({ act: "fork", label: t("dialogs.fork") });
    items.push({ act: "rewind", label: t("dialogs.rewindEditPrev") });
  } else if (item.role === "user") {
    items.push({ act: "rewind", label: t("dialogs.rewindEditThis") });
  }
  if (item.usage) items.push({ act: "usage", label: t("dialogs.usageStats") });
  // D11（dispatch-r14 W-MULTI）：选择此轮（对齐安卓 messageMenuActions 的 `onSelectTurn != null` 项）
  if (turnKeyOfItem(item, state.items)) items.push({ act: "selectTurn", label: t("dialogs.selectTurn") });
  return items;
}

/** 这条消息所在那一轮的 user 消息（assistant 往前找最近一条 user；user 自带）。 */
function turnUserFor(item) {
  if (!item) return null;
  if (item.role === "user") return item;
  const start = state.items.indexOf(item);
  for (let i = start; i >= 0; i -= 1) {
    if (state.items[i].role === "user") return state.items[i];
  }
  return null;
}

/**
 * 回滚 / 修改（dispatch-r12 §1.2e）：统一进入**行内编辑**——
 * 用户消息旁 ✎（title「修改」）与回答尾部「回滚」/「撤回本轮」都走这里：
 * 点后原地把该条用户气泡变成编辑框（预填原文），**不发请求**；点「发送」才同会话 `/tree <entryId>`
 * 回滚并发送编辑后的文本（见 inline-edit.js）。底部 composer 不再被回填、不再有 #rewind-chip。
 */
async function rewindTo(item) {
  if (!state.sessionId) return;
  const userItem = turnUserFor(item);
  if (!userItem) {
    toast(t("dialogs.noUserMessage"));
    return;
  }
  startInlineEdit(userItem);
}

/** 顶栏「回滚」：回滚最后一轮提问（最新一条 user 消息）。 */
export function rewindLastTurn() {
  for (let i = state.items.length - 1; i >= 0; i -= 1) {
    if (state.items[i].role === "user") {
      rewindTo(state.items[i]);
      return;
    }
  }
  toast(t("dialogs.nothingToRewind"));
}

/** 朗读/停止一条 assistant 消息（TTS；与安卓同一交互：进行中再点即停）。 */
function toggleSpeak(item) {
  const synth = window.speechSynthesis;
  if (!synth || typeof window.SpeechSynthesisUtterance !== "function") {
    toast(t("dialogs.speakUnsupported"));
    return;
  }
  if (state.speakingItem === item) {
    synth.cancel();
    state.speakingItem = null;
    return;
  }
  const text = speechText(item.text);
  if (!text) {
    toast(t("dialogs.speakNoText"));
    return;
  }
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = getLocale();
  utterance.onend = () => {
    if (state.speakingItem === item) state.speakingItem = null;
  };
  utterance.onerror = () => {
    if (state.speakingItem === item) state.speakingItem = null;
  };
  state.speakingItem = item;
  synth.speak(utterance);
}

/** 在视口内 clamp：菜单贴右边/底部时向左上翻转，永不溢出窗口。 */
function positionCtxMenu(menu, x, y) {
  menu.style.left = "0px";
  menu.style.top = "0px";
  const { width, height } = menu.getBoundingClientRect();
  const left = Math.max(4, Math.min(x, window.innerWidth - width - 4));
  const top = Math.max(4, Math.min(y, window.innerHeight - height - 4));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function openCtxMenu(item, x, y) {
  const menu = ensureCtxMenu();
  menu.textContent = "";
  for (const { act, label } of msgMenuItems(item)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.act = act;
    btn.setAttribute("role", "menuitem");
    btn.textContent = label;
    menu.append(btn);
  }
  ctxMenu.forItem = item;
  menu.hidden = false;
  positionCtxMenu(menu, x, y);
}

function closeCtxMenu() {
  if (!ctxMenu.el || ctxMenu.el.hidden) return;
  ctxMenu.el.hidden = true;
  ctxMenu.forItem = null;
}

export async function runMsgAction(act, item) {
  if (act === "copy") {
    try {
      await navigator.clipboard.writeText(item.text ?? "");
      toast(t("dialogs.copiedAll"));
    } catch {
      toast(t("dialogs.copyFailed"));
    }
    return;
  }
  if (act === "speak") {
    toggleSpeak(item);
    return;
  }
  if (act === "fork") {
    await forkSession({ item });
    return;
  }
  if (act === "rewind") {
    await rewindTo(item);
    return;
  }
  if (act === "selectTurn") {
    startTurnSelection(item);
    return;
  }
  if (act === "usage") {
    const u = item.usage;
    if (!u) {
      toast(t("dialogs.noUsage"));
      return;
    }
    // 字段名以 `turn_end.usage` 的真实 JSON 为准（input/output/cacheRead/cacheWrite/cost.total），
    // 以前用的是不存在的 `inputTokens/outputTokens` → 永远「入 0 · 出 0」（WEB-AUDIT P0-1）。
    const text = turnUsageText(u, {
      durationMs: item.durationMs,
      contextWindow: state.stats?.contextUsage?.contextWindow ?? null,
    });
    toast(text ? t("dialogs.turnUsage", { text }) : t("dialogs.noUsage"));
  }
}

/** 消息元素 → 渲染项（菜单要拿 item 才能复制/分叉）。 */
function itemForEl(el) {
  const root = el?.closest?.(".msg");
  return root ? state.items.find((it) => it.el === root) ?? null : null;
}

export function bindMsgContextMenu() {
  const box = $("messages");
  let press = null; // {timer, point}

  box.addEventListener("contextmenu", (event) => {
    const item = itemForEl(event.target);
    if (!item) return;
    event.preventDefault();
    openCtxMenu(item, event.clientX, event.clientY);
  });

  const cancel = () => {
    clearTimeout(press?.timer);
    press = null;
  };
  box.addEventListener("pointerdown", (event) => {
    // 鼠标左键/触摸/笔都认；鼠标右键交给 contextmenu（否则会先起长按计时）
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const item = itemForEl(event.target);
    if (!item) return;
    cancel();
    const point = { x: event.clientX, y: event.clientY };
    const timer = setTimeout(() => {
      press = null;
      openCtxMenu(item, point.x, point.y);
    }, LONG_PRESS_MS);
    press = { timer, point };
  });

  box.addEventListener("pointermove", (event) => {
    if (!press) return;
    if (Math.hypot(event.clientX - press.point.x, event.clientY - press.point.y) > LONG_PRESS_MOVE_PX) cancel();
  });
  box.addEventListener("pointerup", cancel);
  box.addEventListener("pointercancel", cancel);
  // 菜单开着时在消息区滚动（滚轮/触摸滑动都会触发 scroll）就销毁
  box.addEventListener("scroll", closeCtxMenu);
  // 点菜单以外任何地方销毁（capture 阶段，免得被 stopPropagation 绕开）
  document.addEventListener("pointerdown", (event) => {
    if (ctxMenu.el && !ctxMenu.el.hidden && !ctxMenu.el.contains(event.target)) closeCtxMenu();
  }, true);
  window.addEventListener("blur", closeCtxMenu);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeCtxMenu();
  });
}

/**
 * 锚定弹出菜单（#menu，R8-F1）：rail ⋯ / 顶栏 ⋯ / 任何「贴着按钮」的菜单都走 openMenuAt(anchor)。
 * 以前 #menu 是 `.menu { position:absolute; top:48px; right:8px }`，挂在折叠态被 `hidden` 的
 * #btn-menu 上 ⇒ 点图标栏 ⋯ 菜单出现在窗口右上角（用户截图）。现在落点现算：fixed + 视口
 * clamp + 下方放不下就上翻 + 左窄栏从按钮右侧长出（menuPlacement 纯函数）。
 */
export const anchoredMenu = { el: null, anchor: null };

/** @param {HTMLElement} menu @param {HTMLElement} anchor */
export function openMenuAt(menu, anchor) {
  // 另一张锚定菜单（顶栏 ⋯ / 组头 ⋮）还开着就先收掉，免得两张菜单叠在一起
  if (anchoredMenu.el && anchoredMenu.el !== menu) anchoredMenu.el.hidden = true;
  menu.hidden = false;
  menu.style.position = "fixed";
  // 先挪到窗口外量尺寸：量完再定位，否则首帧会从旧位置闪一次
  menu.style.left = "-9999px";
  menu.style.top = "0px";
  const size = menu.getBoundingClientRect();
  const pos = menuPlacement(anchor.getBoundingClientRect(), size, {
    width: window.innerWidth,
    height: window.innerHeight,
  });
  menu.style.left = `${Math.round(pos.left)}px`;
  menu.style.top = `${Math.round(pos.top)}px`;
  menu.dataset.placement = pos.placement;
  menu.dataset.anchor = anchor.id;
  anchoredMenu.el = menu;
  anchoredMenu.anchor = anchor;
}

/** @returns {boolean} 这次调用是否真关掉了菜单（Escape 用它决定要不要继续往下处理） */
export function closeAnchoredMenu() {
  const menu = anchoredMenu.el;
  if (!menu || menu.hidden) return false;
  menu.hidden = true;
  delete menu.dataset.anchor;
  anchoredMenu.el = null;
  anchoredMenu.anchor = null;
  return true;
}

/** 点同一个按钮＝开关；点另一个锚点＝就地改挂到新按钮旁。 */
export function toggleMenuAt(anchor) {
  const menu = $("menu");
  if (anchoredMenu.anchor === anchor && !menu.hidden) closeAnchoredMenu();
  else {
    // 菜单每次打开都按当前会话重算「收起/展开全部过程」的文案：状态可能被另一个会话改过
    syncProcessFoldLabel();
    openMenuAt(menu, anchor);
  }
}

/** 组头 ⋮ 菜单当前指向的 cwd（抽屉重画后锚点会换新，选择存这里不掉）。 */
let groupMenuCwd = null;

/**
 * 工作区组头 ⋮：复用同一个 openMenuAt(anchor) 定位器（不另写一套）。
 * 项集合 = 折叠/展开该组（低频）+ 删除工作区（红字，二次确认）。
 * 「查看全部会话」已删：与组尾「显示全部 N 个会话」是同一动作的重复入口。
 */
export function toggleGroupMenu(anchor) {
  const menu = $("group-menu");
  if (anchoredMenu.anchor === anchor && !menu.hidden) {
    closeAnchoredMenu();
    return;
  }
  groupMenuCwd = anchor.dataset.cwd ?? null;
  const collapsed = state.collapsedGroups.includes(groupMenuCwd);
  $("btn-group-toggle").textContent = collapsed ? t("dialogs.expandGroup") : t("dialogs.collapseGroup");
  // 「未分类」（cwd 空串）不是一个真实工作区：没有可删的 cwd，删除项直接不出
  $("btn-group-delete").hidden = !groupMenuCwd;
  // 契约 A：未标记时「标记为不活跃」，已标记时「取消不活跃标记」（服务端 inactive 字段为准）
  const inactive = workspaceIsInactive(state.workspaces, groupMenuCwd);
  const inactiveBtn = $("btn-group-inactive");
  inactiveBtn.hidden = !groupMenuCwd;
  inactiveBtn.textContent = inactiveMenuLabel(inactive);
  applyGroupInactiveOperatorGate(inactiveBtn, Boolean(groupMenuCwd));
  probeOpsOperator().then(syncGroupInactiveGate);
  syncGroupMenuPin();
  openMenuAt(menu, anchor);
}

/** Q7/P1-2：未授权（非 operator）时把「标记为不活跃」置灰并给主机侧授权提示（工作区写端点同入 operator 门）。 */
function applyGroupInactiveOperatorGate(btn, hasCwd) {
  if (!btn) return;
  const denied = hasCwd && opsIsOperatorKnown() === false;
  btn.disabled = !hasCwd || denied;
  if (denied) btn.title = t("workspaces.markInactiveNeedOperator");
  else btn.removeAttribute("title");
}

function syncGroupInactiveGate() {
  if (!$("group-menu").hidden) applyGroupInactiveOperatorGate($("btn-group-inactive"), Boolean(groupMenuCwd));
}

/** dispatch-r14 W-PIN：固定工作区菜单文案（文案随 state.pinnedWorkspaces 切换；未分类空 cwd 不可固定）。 */
function syncGroupMenuPin() {
  const btn = $("btn-pin-workspace");
  if (!btn) return;
  const path = groupMenuCwd ? normalizeWorkspacePath(groupMenuCwd) : "";
  btn.hidden = !path;
  btn.disabled = !path;
  btn.textContent = pinWorkspaceMenuLabel(Boolean(path && state.pinnedWorkspaces.includes(path)));
  // workspace-groups-r1 G5：未分类（空 cwd）没有可归组的工作区路径 ⇒ 「移动到分组」不可用。
  const moveBtn = $("btn-group-move");
  if (moveBtn) {
    moveBtn.hidden = !path;
    moveBtn.disabled = !path;
  }
}

/** 会话行 ⋮ 当前指向的会话 id（抽屉重画后锚点会换新，选择存这里不掉）。 */
let sessionMenuId = null;

/**
 * 会话行 ⋮（W3；web-pin-menu-r1 U2 精简）：复用同一个 openMenuAt(anchor) 定位器（不另写一套）。
 * 只保留列表级项：重命名 / 删除 / 回收槽位（标记不活跃）/ 多选（选择会话）/ 固定会话。
 * 内容级操作（复制为新分支 / 导出分享 / 压缩上下文 / 压缩前历史）已移到会话内入口
 * （顶栏 `#session-actions` 的压缩 + 顶栏 ⋯ `#menu`），不再对非当前会话 spawn pi 子进程。
 */
export function toggleSessionMenu(anchor, id) {
  const menu = $("session-menu");
  if (anchoredMenu.anchor === anchor && !menu.hidden) {
    closeAnchoredMenu();
    return;
  }
  sessionMenuId = id ?? null;
  syncSessionMenuInactive();
  syncSessionMenuPin();
  probeOpsOperator().then(() => {
    if (!$("session-menu").hidden) syncSessionMenuInactive();
  });
  openMenuAt(menu, anchor);
}

/** dispatch-r14 W-PIN：固定会话菜单文案（目标在 state.pinnedSessions 里 ⇒ 取消固定会话）。 */
function syncSessionMenuPin() {
  const btn = $("btn-pin-session");
  if (!btn) return;
  const id = sessionMenuTarget();
  btn.textContent = pinSessionMenuLabel(Boolean(id && state.pinnedSessions.includes(id)));
}

/**
 * dispatch-r12 U1：「回收槽位（标记不活跃）」只对 live 会话可见/可用（非 live 没有槽位可回收）。
 * 判据 = 该行在 registry 快照 `state.liveSessions` 里（回落已载入行上的 `live` 布尔）。
 */
function syncSessionMenuInactive() {
  const btn = $("btn-session-inactive");
  if (!btn) return;
  const id = sessionMenuTarget();
  const live =
    Boolean(id) &&
    ((state.liveSessions ?? []).some((row) => row?.id === id) ||
      (state.sessions ?? []).some((row) => row?.id === id && row.live === true));
  btn.hidden = !live;
  btn.disabled = !live;
  // Q7/P1-2：未授权（非 operator）时置灰 + 主机侧授权提示（未知/旧 hub 不置灰）。
  if (live && opsIsOperatorKnown() === false) {
    btn.disabled = true;
    btn.title = t("sessionMenu.reclaimNeedOperator");
  } else if (live) {
    btn.title = t("sessionMenu.reclaimTitle");
  }
}

/** 会话行菜单的目标 id（缺省 = 当前会话，顶栏 ⋯ 行为不变）。 */
export function sessionMenuTarget() {
  return sessionMenuId ?? state.sessionId;
}

/** 拉全量会话（删除工作区前统计用）：单页上限 1000，按 updatedAt 游标翻到底（最多 20 页防死循环）。 */
async function fetchAllSessions() {
  const rows = [];
  let before = null;
  for (let page = 0; page < 20; page += 1) {
    const data = await api(olderSessionsQuery(before, 1000));
    const pageRows = Array.isArray(data?.sessions) ? data.sessions : [];
    rows.push(...pageRows);
    if (!data?.truncated || !pageRows.length) break;
    const cursor = pageRows[pageRows.length - 1]?.updatedAt;
    if (!cursor || cursor === before) break;
    before = cursor;
  }
  return mergeSessionPages(rows, []);
}

/**
 * 删除工作区（对齐安卓 mobile-r14 #4）：把该 cwd 下的会话逐个删掉（`?delete=1` 连会话文件），
 * 再清掉本地的折叠/展开/上次 cwd 入口；**磁盘上的目录/文件不动**。
 * 数量先补拉全量再统计 —— 抽屉只载入首页，按已载入行数算会少删（257 个会话的工作区就是这种）。
 */
export async function deleteWorkspace() {
  const cwd = groupMenuCwd;
  closeAnchoredMenu();
  if (!cwd) return;
  let rows;
  try {
    toast(t("dialogs.countingSessions"));
    rows = await fetchAllSessions();
  } catch (err) {
    showError(t("dialogs.countFailed", { message: err.message }));
    return;
  }
  const ids = rows.filter((row) => normalizeWorkspacePath(row.cwd) === cwd).map((row) => row.id);
  const ok = window.confirm(t("dialogs.deleteWorkspaceConfirm", { cwd, count: ids.length }));
  if (!ok) return;
  if (ids.length) toast(t("dialogs.deletingSessions", { count: ids.length }));
  const deletedIds = new Set();
  let failed = 0;
  for (const id of ids) {
    try {
      await api(`${endpointPath("session-delete", { id })}?delete=1`, { method: "DELETE", body: {} });
      deletedIds.add(id);
    } catch {
      // 单条失败（409 被别的进程持锁 / 404）不中断整批，最后一次性报数
      failed += 1;
    }
  }
  // 只有全部删成功才移入口：有失败时工作区里还留着会话，收掉入口等于把它们藏起来
  if (!failed) {
    state.collapsedGroups = state.collapsedGroups.filter((path) => path !== cwd);
    store(STORE_KEYS.collapsedGroups, JSON.stringify(state.collapsedGroups));
    state.expandedGroups.delete(cwd);
    if (normalizeWorkspacePath(store(STORE_KEYS.cwd) || "") === cwd) unstore(STORE_KEYS.cwd);
  }
  // 用「真删成功」的集合判断当前会话：409 持锁时它还在，不能把用户踢出去
  const currentDeleted = Boolean(state.sessionId) && deletedIds.has(state.sessionId);
  if (currentDeleted) await resetSessionView();
  else {
    await loadSessions().catch(() => {});
    renderDrawer();
  }
  const done = deletedIds.size;
  toast(
    failed
      ? t("dialogs.deletedSomeFailed", { done, failed })
      : t("dialogs.deletedOk", { done }),
  );
}

/**
 * 工作区组头 ⋮ 的「标记为不活跃 / 取消不活跃标记」（mobile-ux-r1 契约 A）：
 * 1) POST /v1/workspaces/inactive {path, inactive}；
 * 2) inactive:true 且当前打开的会话属于该工作区 ⇒ 回到空的新会话视图（复用关闭当前会话视图路径，
 *    不发 DELETE）；
 * 3) 刷新 /v1/workspaces + /v1/sessions（loadSessions 一次拉两份列表）。
 */
export async function toggleWorkspaceInactive() {
  const cwd = groupMenuCwd;
  closeAnchoredMenu();
  if (!cwd) return;
  const inactive = !workspaceIsInactive(state.workspaces, cwd);
  try {
    await postWorkspaceInactive(cwd, inactive);
  } catch (err) {
    if (err?.code === "operator_required") {
      markOpsOperatorDenied();
      toast(t("error.operator_required"));
    } else {
      showError(t("dialogs.markWorkspaceFailed", { message: err.message }));
    }
    return;
  }
  const currentPath = normalizeWorkspacePath(
    state.session?.cwd ?? state.sessions.find((row) => row.id === state.sessionId)?.cwd ?? "",
  );
  if (inactive && state.sessionId && currentPath === normalizeWorkspacePath(cwd)) {
    resetToEmptyView();
  }
  await loadSessions().catch(() => {});
  renderDrawer();
  toast(inactive ? t("dialogs.markedInactive", { cwd }) : t("dialogs.unmarkedInactive", { cwd }));
}

/**
 * 工作区组头 ⋮ 的「固定工作区 / 取消固定工作区」（dispatch-r14 W-PIN）：有序列表写回 localStorage
 * 并立刻重画抽屉（新固定追加末尾；不存在/重命名过的旧固定项由 pinnedFirst 当普通项忽略）。
 */
export function toggleWorkspacePin() {
  const cwd = groupMenuCwd;
  closeAnchoredMenu();
  const path = cwd ? normalizeWorkspacePath(cwd) : "";
  if (!path) return;
  const next = togglePinned(state.pinnedWorkspaces, path);
  state.pinnedWorkspaces = next;
  store(STORE_KEYS.pinnedWorkspaces, serializePinned(next));
  renderDrawer();
  toast(next.includes(path) ? t("dialogs.pinnedWorkspace") : t("dialogs.unpinnedWorkspace"));
}

export function toggleGroupCollapsed() {
  const cwd = groupMenuCwd;
  closeAnchoredMenu();
  if (!cwd) return;
  state.collapsedGroups = toggleCollapsedGroup(state.collapsedGroups, cwd);
  store(STORE_KEYS.collapsedGroups, JSON.stringify(state.collapsedGroups));
  renderDrawer();
}

// ---------- 工作区自定义分组（workspace-groups-r1 G5/G6/G7） ----------

/** 「移动到分组」弹层的目标 cwd。 */
let moveGroupCwd = "";

function openModalById(id) {
  const el = $(id);
  if (el) el.hidden = false;
}

function closeModalById(id) {
  const el = $(id);
  if (el) el.hidden = true;
}

/** 分组管理弹层模式：true = 只显示「新建分组」表单（顶栏新建按钮进入）；false = 完整管理。 */
let groupManageCreateOnly = false;

function closeGroupModals() {
  closeModalById("move-group-modal");
  closeModalById("group-manage-modal");
  moveGroupCwd = "";
  groupManageCreateOnly = false;
}

/** 打开「移动到分组」弹层：列出未分组 + 各自定义分组，当前归属项打勾/置灰标记。 */
export function openMoveGroupDialog(cwd = groupMenuCwd) {
  closeAnchoredMenu();
  moveGroupCwd = cwd ? normalizeWorkspacePath(cwd) : "";
  if (!moveGroupCwd) return;
  const list = $("move-group-list");
  if (!list) return;
  list.textContent = "";
  const current = groupOfWorkspace(state.workspaceGroups, moveGroupCwd);
  const entries = [
    { id: "", name: t("drawer.groupUngrouped") },
    ...state.workspaceGroups.map((g) => ({ id: g.id, name: g.name })),
  ];
  for (const entry of entries) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "group-pick-item" + (entry.id === current ? " active" : "");
    btn.dataset.targetGroup = entry.id;
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", entry.id === current ? "true" : "false");
    btn.textContent = entry.name;
    if (entry.id === current) btn.append(document.createTextNode(` · ${t("drawer.groupCurrent")}`));
    list.append(btn);
  }
  openModalById("move-group-modal");
}

function chooseMoveGroup(targetGroupId) {
  if (!moveGroupCwd) return;
  const next = moveWorkspaceToGroup(state.workspaceGroups, moveGroupCwd, targetGroupId);
  saveWorkspaceGroups(next);
  renderDrawer();
  closeGroupModals();
  toast(t("dialogs.groupMoved"));
}

/**
 * 分组弹层：默认完整管理（改名 / 上移下移 / 删除二次确认 / 新建）；
 * `{ createOnly: true }` = 顶栏「新建分组」入口，只露出新建表单（提交后自动关层）。
 */
export function openGroupManageDialog(options = {}) {
  closeAnchoredMenu();
  groupManageCreateOnly = Boolean(options?.createOnly);
  const title = $("group-manage-title");
  if (title) title.textContent = t(groupManageCreateOnly ? "drawer.groupCreate" : "drawer.groupManage");
  const list = $("group-manage-list");
  if (list) {
    list.hidden = groupManageCreateOnly;
    if (!groupManageCreateOnly) renderGroupManageList();
  }
  const input = $("group-manage-new-name");
  if (input) input.value = "";
  openModalById("group-manage-modal");
  if (groupManageCreateOnly && input) input.focus();
}

function renderGroupManageList() {
  const list = $("group-manage-list");
  if (!list) return;
  list.textContent = "";
  if (!state.workspaceGroups.length) {
    const empty = document.createElement("p");
    empty.className = "hint small";
    empty.textContent = t("drawer.groupEmpty");
    list.append(empty);
    return;
  }
  state.workspaceGroups.forEach((group, index) => {
    const row = document.createElement("div");
    row.className = "group-manage-row";
    row.dataset.groupId = group.id;
    const name = document.createElement("span");
    name.className = "group-manage-name";
    name.textContent = group.name;
    name.title = group.name;
    const actions = document.createElement("span");
    actions.className = "group-manage-actions";
    const makeBtn = (cls, label, disabled = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `btn small ${cls}`;
      btn.dataset.groupAction = cls;
      btn.dataset.groupId = group.id;
      btn.textContent = label;
      btn.title = label;
      btn.setAttribute("aria-label", label);
      btn.disabled = disabled;
      return btn;
    };
    actions.append(
      makeBtn("group-rename", t("drawer.groupRename")),
      makeBtn("group-up", t("drawer.groupMoveUp"), index === 0),
      makeBtn("group-down", t("drawer.groupMoveDown"), index === state.workspaceGroups.length - 1),
      makeBtn("group-delete", t("drawer.groupDelete")),
    );
    row.append(name, actions);
    list.append(row);
  });
}

function onGroupManageClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const btn = target.closest("[data-group-action]");
  if (!btn || btn.disabled) return;
  const id = btn.dataset.groupId ?? "";
  const action = btn.dataset.groupAction ?? "";
  const current = state.workspaceGroups.find((g) => g.id === id);
  if (!current) return;
  if (action === "group-rename") {
    const nextName = window.prompt(t("dialogs.groupRenamePrompt"), current.name);
    if (nextName === null) return;
    saveWorkspaceGroups(renameWorkspaceGroup(state.workspaceGroups, id, nextName));
  } else if (action === "group-up") {
    saveWorkspaceGroups(moveWorkspaceGroup(state.workspaceGroups, id, -1));
  } else if (action === "group-down") {
    saveWorkspaceGroups(moveWorkspaceGroup(state.workspaceGroups, id, 1));
  } else if (action === "group-delete") {
    if (!window.confirm(t("dialogs.groupDeleteConfirm", { name: current.name }))) return;
    saveWorkspaceGroups(deleteWorkspaceGroup(state.workspaceGroups, id));
  } else {
    return;
  }
  renderGroupManageList();
  renderDrawer();
}

function submitNewGroup(event) {
  event.preventDefault();
  const input = $("group-manage-new-name");
  const name = input ? input.value : "";
  if (!name.trim()) return;
  saveWorkspaceGroups(createWorkspaceGroup(state.workspaceGroups, name));
  if (input) input.value = "";
  if (groupManageCreateOnly) {
    renderDrawer();
    closeGroupModals();
    return;
  }
  renderGroupManageList();
  renderDrawer();
}

/** 销毁路径：外部点击 / 失焦 / 任何滚动（fixed 菜单不跟滚）/ resize（窗口变了就得重算）。 */
export function bindAnchoredMenu() {
  for (const menu of [$("menu"), $("group-menu"), $("session-menu"), $("live-menu"), $("agent-panel")]) {
    menu.addEventListener("pointerdown", (event) => event.stopPropagation());
  }
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!anchoredMenu.anchor) return;
      // 锚点自己的点击交给 toggle* 入口，否则会「先关再开」
      if (anchoredMenu.el.contains(event.target) || anchoredMenu.anchor.contains(event.target)) return;
      closeAnchoredMenu();
    },
    true,
  );
  window.addEventListener("blur", () => closeAnchoredMenu());
  // 捕获阶段收所有滚动容器（消息区 / 会话列表 / 窗口）的事件
  window.addEventListener("scroll", () => closeAnchoredMenu(), true);
  window.addEventListener("resize", () => closeAnchoredMenu());
}

/** 只让抽屉可见（数据已经在 state 里），不重新拉列表。 */
export function showDrawer() {
  $("drawer").hidden = false;
  $("scrim").hidden = false;
  // 窄屏抽屉的开关语义也落在同一个 ☰ 上（宽屏由 applySidebarCollapsed 管折叠态）
  if (!isWideScreen()) $("btn-drawer")?.setAttribute("aria-expanded", "true");
}

/**
 * 桌面侧栏折叠态落到 DOM：`body.sidebar-collapsed` 只在 `@media (min-width:900px)`
 * 里生效（窄屏抽屉的 hidden/scrim 语义一点不动）；两个按钮的 aria-expanded 跟着走。
 */
export function applySidebarCollapsed() {
  // 折叠/展开会把锚点按钮自己藏起来（rail ⋯ ↔ 顶栏 ⋯），菜单得跟着消失
  closeAnchoredMenu();
  document.body.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
  // 唯一的开关：宽屏看折叠态，窄屏看抽屉是否真的开着（跨断点 resize 时两者会切换）
  const expanded = isWideScreen() ? !state.sidebarCollapsed : !$("drawer").hidden;
  $("btn-drawer")?.setAttribute("aria-expanded", String(expanded));
  applyTopbarChrome();
}

/**
 * 侧栏开关的唯一入口：`#btn-drawer`（☰，fixed；宽屏在内容区顶栏行，窄屏在抽屉头左侧同一行）。
 * 用户 2026-12-10 提「功能相近的放一起」——抽屉头的 ‹ 与图标栏的 🔍 已删：
 * 收起 = 同一个 ☰，搜索 = 展开列表里的搜索框（`Ctrl/⌘+K` 仍直达）。
 * - 宽屏折叠态：图标栏接管 ＋/⋯ ⇒ 顶栏 ＋/⋯ 让位（`hidden`）。
 * - <900px：图标栏 CSS `display:none`（不在 tab 序列），顶栏保留 ＋/⋯。
 * 用 `hidden` 属性而不是 CSS 遮盖，保证「看不见 = 不可点 = 不可 tab」。
 */
function applyTopbarChrome() {
  const railOnly = isWideScreen() && state.sidebarCollapsed;
  for (const id of ["btn-new", "btn-menu"]) {
    const el = $(id);
    if (el) el.hidden = railOnly;
  }
}

export function setSidebarCollapsed(collapsed) {
  if (collapsed === state.sidebarCollapsed) return;
  const anchor = state.pinned ? null : captureScrollAnchor();
  state.sidebarCollapsed = collapsed;
  store(STORE_KEYS.sidebarCollapsed, collapsed ? "1" : "0");
  applySidebarCollapsed();
  restoreScrollAnchor(anchor);
}

/** 顶栏 ☰ / 侧栏收起按钮：宽屏切折叠态，窄屏还是原来的抽屉开关。 */
export function toggleSidebar() {
  if (isWideScreen()) setSidebarCollapsed(!state.sidebarCollapsed);
  else if ($("drawer").hidden) openDrawer();
  else closeDrawer();
}

export function openDrawer() {
  if (isWideScreen() && state.sidebarCollapsed) setSidebarCollapsed(false);
  showDrawer();
  loadSessions().catch(() => {});
}

export function closeDrawer() {
  $("drawer").hidden = true;
  $("scrim").hidden = true;
  // 宽屏抽屉常驻（CSS 强制 display），只有窄屏才是「真的关了」
  if (!isWideScreen()) $("btn-drawer")?.setAttribute("aria-expanded", "false");
}

/** 菜单与抽屉：侧栏开合、锚定菜单、组菜单、全局键盘、收起全部过程、重命名（由 app.js#wire 调用）。 */
export function bindDialogs() {
  $("btn-drawer").addEventListener("click", toggleSidebar);
  // 跨断点拖窗：顶栏入口/☰ 的 aria 语义都跟着宽度变（applySidebarCollapsed 内部会转调 applyTopbarChrome）
  window.addEventListener("resize", applySidebarCollapsed);
  // 图标栏 ⋯ 与顶栏 ⋯ 走同一个定位器：菜单从被点的按钮旁长出（R8-F1）
  $("btn-rail-more").addEventListener("click", () => toggleMenuAt($("btn-rail-more")));
  bindMsgContextMenu();
  bindAnchoredMenu();
  // 组头 ⋮ 菜单（与顶栏 ⋯ 同一个 openMenuAt 定位器）
  $("btn-group-toggle").addEventListener("click", toggleGroupCollapsed);
  $("btn-group-inactive").addEventListener("click", () => toggleWorkspaceInactive());
  $("btn-pin-workspace").addEventListener("click", () => toggleWorkspacePin());
  $("btn-group-move").addEventListener("click", () => openMoveGroupDialog());
  $("btn-group-delete").addEventListener("click", () => deleteWorkspace());
  // workspace-groups-r1：移动弹层（点项即选）+ 分组管理弹层（事件委托容器）
  $("move-group-list").addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-target-group]") : null;
    if (!target) return;
    chooseMoveGroup(target.dataset.targetGroup ?? "");
  });
  $("move-group-cancel").addEventListener("click", closeGroupModals);
  $("group-manage-list").addEventListener("click", onGroupManageClick);
  $("group-manage-new").addEventListener("submit", submitNewGroup);
  $("group-manage-close").addEventListener("click", closeGroupModals);
  $("scrim").addEventListener("click", closeDrawer);
  // 键盘：Esc 关「更多」菜单 / 窄屏抽屉；Ctrl(⌘)+K 直接跳到会话搜索
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      // 分组弹层开着时 Esc 先关弹层（D12 返回键语义）
      if (!$("move-group-modal").hidden || !$("group-manage-modal").hidden) {
        closeGroupModals();
        return;
      }
      // 行内编辑先吃 Esc（取消编辑、恢复原气泡；不动底部草稿）：它是最新一次用户动作
      if (cancelInlineEdit()) return;
      if (closeAnchoredMenu()) return;
      // 宽屏下抽屉是常驻侧栏，不接受 Esc 关闭
      if (!isWideScreen() && !$("drawer").hidden) closeDrawer();
      return;
    }
    const action = hotkeyAction(event);
    if (action) {
      event.preventDefault();
      if (action === HOTKEY_ACTIONS.SEARCH) {
        openDrawer();
        const search = $("session-search");
        search.focus();
        search.select();
      } else {
        // Ctrl/⌘+B：折叠/展开侧栏（与参考端 DSH 的 sidebar.left.toggle 同一个键位习惯）
        toggleSidebar();
      }
      return;
    }
  });
  $("btn-menu").addEventListener("click", () => toggleMenuAt($("btn-menu")));
  // 「收起全部过程 / 展开全部过程」：一个开关，文案与状态都由 processFoldLabel(processFoldedNow()) 决定
  $("btn-process-fold").addEventListener("click", () => {
    closeAnchoredMenu();
    applyProcessFolded(!processFoldedNow());
  });
  $("btn-rename").addEventListener("click", async () => {
    closeAnchoredMenu();
    await renameSession();
  });
  // D11（dispatch-r14 W-MULTI）：多选工具条按钮 + 分享预览面板 + 轮次多选单击捕获（app.js 的 wire 不改）
  bindSelection();
}
