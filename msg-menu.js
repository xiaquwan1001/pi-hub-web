// 消息气泡的右键 / 长按上下文菜单（从 dialogs.js 拆出：dialogs.js 撞 800 行模块门）。
// 只造菜单与定位（position:fixed + 视口 clamp），动作执行仍走 dialogs.js#runMsgAction（由 bindDialogs link 进来）。

import { $, LONG_PRESS_MS, state } from "./state.js";
import { t } from "./i18n.js";
import { turnKeyOfItem } from "./selection-model.js";
// B-27：消息菜单唯一项表在纯模型层（A14：渲染层不得定义与意图表声明同名的纯函数）。
import { messageMenuActions } from "./model-view.js";
// 过程块 / 系统通知的「回到此处」纯判据（landing 对照 pi resolveTreeNavigationTarget；缺 entryId 不伪造）。
import {
  REWIND_BLOCK_KINDS,
  rewindHereMenuTarget,
  rewindTargetOfBlock,
  rewindTargetOfItem,
} from "./rewind-entry.js";

let runMsgActionImpl = null;

/** 由 dialogs.js#bindDialogs 装配菜单点击动作（打破 dialogs ↔ msg-menu 的 import 环）。 */
export function linkMsgMenu(fn) {
  runMsgActionImpl = typeof fn === "function" ? fn : null;
}

// ---------- 气泡上下文菜单 ----------
// 鼠标右键 / 触摸长按 ≥LONG_PRESS_MS 在**指针坐标**画一个 position:fixed 的小菜单（不是顶层页面、不是底栏 sheet）；
// pointerdown 到菜单外 / 窗口 blur / Escape / 消息区滚动 即销毁（W1-a）。
const LONG_PRESS_MOVE_PX = 10;

/** @type {{el: HTMLElement, forItem: any, rewindTarget: any}|null} */
const ctxMenu = { el: null, forItem: null, rewindTarget: null };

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
    const act = btn.dataset.act;
    // 思考/工具块的锚点是块所属 message 的 entryId（不是过程组宿主）；系统通知取条目自身 entryId。
    const target = act === "rewindHere" ? ctxMenu.rewindTarget ?? null : null;
    const item = target
      ? { ...ctxMenu.forItem, entryId: target.entryId || "", role: target.kind === "system" || target.kind === "customMessage" || target.kind === "user" ? "user" : "assistant" }
      : ctxMenu.forItem;
    runMsgActionImpl?.(act, item);
    closeCtxMenu();
  });
  document.body.append(menu);
  ctxMenu.el = menu;
  return menu;
}

function msgMenuItems(item, rewindTarget = null) {
  // 项表/顺序由纯函数 `messageMenuActions` 定（B-27，与安卓 MessageMenu.kt 同源）；这里只映射文案与 speaking 态。
  const acts = messageMenuActions({
    role: item.role,
    hasText: Boolean(String(item.text ?? "").trim()),
    hasUsage: Boolean(item.usage),
    canFork: item.role === "assistant",
    canShare: Boolean(String(item.text ?? "").trim()),
    canEditResend: item.role === "user",
    canSelectTurn: Boolean(turnKeyOfItem(item, state.items)),
  });
  const table = [
    { act: "copy", label: t("dialogs.copyAll") },
    { act: "speak", label: state.speakingItem === item ? t("dialogs.speakStop") : t("dialogs.speak") },
    { act: "rewind", label: item.role === "assistant" ? t("dialogs.rewindEditPrev") : t("dialogs.rewindEditThis") },
    { act: "fork", label: t("dialogs.fork") },
    { act: "usage", label: t("dialogs.usageStats") },
    { act: "share", label: t("dialogs.shareTurn") },
    { act: "editAndSend", label: t("dialogs.editAndSend") },
    { act: "selectTurn", label: t("dialogs.selectTurn") },
  ];
  const items = acts.map((act) => table.find((entry) => entry.act === act)).filter(Boolean);
  // N6（rewind-any-point-r1）：assistant/中断 条目的「回退到此处」直达（落该条 entryId）。
  // B-27 项表（`model-view.js#messageMenuActions`）本轮不动 ⇒ 只在本渲染层菜单额外插入；
  // 旧「回滚」（rewind，落本轮 user）保留原位。
  if (item?.entryId && item.role === "assistant") {
    const at = items.findIndex((entry) => entry.act === "rewind");
    items.splice(at >= 0 ? at + 1 : items.length, 0, { act: "rewindHere", label: t("rewind.menuHere") });
  }
  // 思考/工具块（锚点为块所属 message entryId）、系统通知与 custom_message：同一「回到此处」入口；
  // 缺 entryId（旧会话/流式未落盘）也照常给出诚实入口（点击走 confirmNoEntry，不伪造锚点）。
  const here = rewindHereMenuTarget(rewindTarget ?? rewindTargetOfItem(item));
  if (here && !items.some((entry) => entry.act === "rewindHere")) {
    const at = items.findIndex((entry) => entry.act === "rewind");
    const hereLabel = t("rewind.menuHere");
    items.splice(at >= 0 ? at + 1 : items.length, 0, { act: "rewindHere", label: hereLabel });
  }
  if (here) {
    const hit = items.find((entry) => entry.act === "rewindHere");
    if (hit && !here.entryId) {
      hit.title = t("rewind.confirmNoEntry");
      hit.missing = true;
    }
  }
  return items;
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

function openCtxMenu(item, x, y, rewindTarget = null) {
  const menu = ensureCtxMenu();
  menu.textContent = "";
  for (const entry of msgMenuItems(item, rewindTarget)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.act = entry.act;
    btn.setAttribute("role", "menuitem");
    btn.textContent = entry.label;
    if (entry.title) btn.title = entry.title;
    if (entry.missing) {
      btn.dataset.missingEntry = "1";
      btn.setAttribute("aria-disabled", "true");
    }
    menu.append(btn);
  }
  ctxMenu.forItem = item;
  ctxMenu.rewindTarget = rewindTarget;
  menu.hidden = false;
  positionCtxMenu(menu, x, y);
}

function closeCtxMenu() {
  if (!ctxMenu.el || ctxMenu.el.hidden) return;
  ctxMenu.el.hidden = true;
  ctxMenu.forItem = null;
  ctxMenu.rewindTarget = null;
}

/** 消息元素 → 渲染项（菜单要拿 item 才能复制/分叉）。 */
function itemForEl(el) {
  const root = el?.closest?.(".msg");
  return root ? state.items.find((it) => it.el === root) ?? null : null;
}

/** 事件目标所属的思考/工具块 → 目标（过程组跨 message 搬运后仍按块上的 dataset.rewindOwner 找原属消息）。 */
function blockRewindTarget(el) {
  const block = el?.closest?.(".thinking-block, .tool-card") ?? null;
  if (!block) return null;
  const kind = block.classList?.contains("thinking-block") ? REWIND_BLOCK_KINDS.THINKING : REWIND_BLOCK_KINDS.TOOL_CALL;
  return rewindTargetOfBlock(kind, block.dataset?.rewindOwner ?? "");
}

function rewindTargetForEl(el, item) {
  return blockRewindTarget(el) ?? rewindTargetOfItem(item);
}

export function bindMsgContextMenu() {
  const box = $("messages");
  let press = null; // {timer, point, rewindTarget}

  box.addEventListener("contextmenu", (event) => {
    const item = itemForEl(event.target);
    if (!item) return;
    event.preventDefault();
    openCtxMenu(item, event.clientX, event.clientY, rewindTargetForEl(event.target, item));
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
    const rewindTarget = rewindTargetForEl(event.target, item);
    const timer = setTimeout(() => {
      press = null;
      openCtxMenu(item, point.x, point.y, rewindTarget);
    }, LONG_PRESS_MS);
    press = { timer, point, rewindTarget };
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

