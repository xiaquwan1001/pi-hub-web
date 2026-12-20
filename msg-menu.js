// 消息气泡的右键 / 长按上下文菜单（从 dialogs.js 拆出：dialogs.js 撞 800 行模块门）。
// 只造菜单与定位（position:fixed + 视口 clamp），动作执行仍走 dialogs.js#runMsgAction（由 bindDialogs link 进来）。

import { $, LONG_PRESS_MS, state } from "./state.js";
import { t } from "./i18n.js";
import { turnKeyOfItem } from "./selection-model.js";

let runMsgActionImpl = null;

/** 由 dialogs.js#bindDialogs 装配菜单点击动作（打破 dialogs ↔ msg-menu 的 import 环）。 */
export function linkMsgMenu(fn) {
  runMsgActionImpl = typeof fn === "function" ? fn : null;
}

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
    runMsgActionImpl?.(btn.dataset.act, ctxMenu.forItem);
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

