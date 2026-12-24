// 工作区自定义分组弹层（workspace-groups-r1 G5/G6/G7 + N4 user-todo-20261220-r2 + R1 user-todo-20261222-r2）：
//   - 「移动到分组」弹层（点项即选）；
//   - 新建分组弹层（只含新建表单：名称 + 目录多选 + 提交/关闭）；N4：提交时逐条校验目录
//     （`GET /v1/workspace?path=`），任一无效就中止并提示 `drawer.groupBadDir`（不半成功）；通过后建组（剥旧组）
//     + 登记本地工作区（清 hidden）+ 切新组 tab（PLAN D-N4-1）；
//   - R1：已有分组气泡右键 / 长按（≥ ROW_MENU_LONG_PRESS_MS）弹锚定菜单（重命名/上移/下移/删除）；
//     重命名在气泡内联输入（Enter/失焦提交、Esc 取消，不弹浏览器提示框）。
// 纯逻辑在 workspace-groups.js / workspaces.js，这里只做 DOM 与 IO。
// 从 dialogs.js 搬出（dialogs.js 撞 800 行模块门）：dialogs.js 只保留转出与 bindDialogs 接线。
import { $, state, store } from "./state.js";
import { api, toast } from "./net.js";
import { endpointPath } from "./protocol-path.js";
import { t } from "./i18n.js";
import { normalizeWorkspacePath } from "./model.js";
import { SETTINGS_STORE_KEYS } from "./model-settings.js";
import {
  createWorkspaceGroupWithPaths,
  deleteWorkspaceGroup,
  groupOfWorkspace,
  moveWorkspaceGroup,
  moveWorkspaceToGroup,
  nextActiveGroupTabAfterCreate,
  renameWorkspaceGroup,
} from "./workspace-groups.js";
import {
  addLocalWorkspacePaths,
  mergeWorkspaceList,
  parsePathList,
  removeHiddenWorkspacePaths,
  serializePathList,
} from "./workspaces.js";
import { renderDrawer, saveWorkspaceGroups } from "./sessions.js";
import { closeGroupDirPicker, openGroupDirPicker, selectedGroupDirPaths } from "./group-dir-picker.js";
import { ROW_MENU_LONG_PRESS_MS } from "./model-menu.js";
import { closeModal, openModal, registerModalCloser } from "./modal-focus.js";

/** 「移动到分组」弹层的目标 cwd。 */
let moveGroupCwd = "";

/** 长按位移容差（与 msg-menu.js 同值：超过即取消长按计时）。 */
const TAB_MENU_MOVE_PX = 10;

/** 分组气泡锚定菜单状态（单一实例，懒创建）。 */
let tabMenuEl = null;
let tabMenuGroupId = "";
let tabMenuTab = null;
let tabMenuBound = false;

/** 提交在飞闸：目录校验是 async（逐个请求 `/v1/workspace?path=`），连点不许建出两个组。 */
let creatingGroup = false;

function clearGroupManageError() {
  const el = $("group-manage-error");
  if (!el) return;
  el.hidden = true;
  el.textContent = "";
}

function setGroupManageError(message) {
  const el = $("group-manage-error");
  if (!el) return;
  el.textContent = message || "";
  el.hidden = !message;
}

export function closeGroupModals() {
  closeModal("move-group-modal");
  closeModal("group-manage-modal");
  moveGroupCwd = "";
  creatingGroup = false;
  clearGroupManageError();
  closeGroupDirPicker();
}

registerModalCloser("move-group-modal", closeGroupModals);
registerModalCloser("group-manage-modal", closeGroupModals);

/** 打开「移动到分组」弹层：列出未分组 + 各自定义分组，当前归属项打勾/置灰标记。 */
export function openMoveGroupDialog(cwd = "") {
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
  openModal("move-group-modal");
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
 * 新建分组弹层（唯一弹层形态）：只渲染新建表单（名称 + 目录多选），不展示已有分组管理列表。
 * 参数保留 `options.createOnly` 兼容既有调用方；无论是否传入都只开新建表单。
 */
export function openGroupManageDialog(_options = {}) {
  creatingGroup = false;
  clearGroupManageError();
  const title = $("group-manage-title");
  if (title) title.textContent = t("drawer.groupCreate");
  const input = $("group-manage-new-name");
  if (input) input.value = "";
  openGroupDirPicker();
  openModal("group-manage-modal");
  if (input) input.focus();
}

/** 事件目标 → 气泡元素与分组记录（只认现有自定义分组；「全部」与「新建分组」不算）。 */
function groupTabHit(event) {
  const raw = event?.target;
  const tab = raw && typeof raw.closest === "function" ? raw.closest("[data-group-tab]") : null;
  if (!tab) return null;
  const id = tab.dataset?.groupTab ?? "";
  const group = state.workspaceGroups.find((g) => g.id === id);
  return group ? { tab, group } : null;
}

function ensureTabMenu() {
  if (tabMenuEl) return tabMenuEl;
  const menu = document.createElement("div");
  menu.id = "group-tab-menu";
  menu.className = "ctx-menu group-tab-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", t("drawer.groupManage"));
  menu.hidden = true;
  menu.addEventListener("pointerdown", (event) => event.stopPropagation());
  menu.addEventListener("click", onTabMenuClick);
  document.body.append(menu);
  tabMenuEl = menu;
  return menu;
}

/** 菜单项表（顺序固定：重命名 / 上移 / 下移 / 删除；首个上移禁用、末个下移禁用）。 */
function tabMenuItems(groupId) {
  const groups = state.workspaceGroups;
  const index = groups.findIndex((g) => g.id === groupId);
  if (index < 0) return [];
  return [
    { act: "rename", label: t("drawer.groupRename") },
    { act: "up", label: t("drawer.groupMoveUp"), disabled: index === 0 },
    { act: "down", label: t("drawer.groupMoveDown"), disabled: index === groups.length - 1 },
    { act: "delete", label: t("drawer.groupDelete") },
  ];
}

function positionTabMenu(menu, anchor) {
  menu.style.left = "0px";
  menu.style.top = "0px";
  const rect = anchor.getBoundingClientRect?.() ?? { left: 0, bottom: 0, width: 0, height: 0 };
  const size = menu.getBoundingClientRect?.() ?? { width: 0, height: 0 };
  const left = Math.max(4, Math.min(rect.left ?? 0, (window.innerWidth ?? 1024) - (size.width ?? 0) - 4));
  const top = Math.max(4, Math.min((rect.bottom ?? 0) + 4, (window.innerHeight ?? 768) - (size.height ?? 0) - 4));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function openTabMenu(tab, groupId) {
  if (!tab || !state.workspaceGroups.some((g) => g.id === groupId)) return;
  const menu = ensureTabMenu();
  menu.textContent = "";
  for (const item of tabMenuItems(groupId)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.groupTabAct = item.act;
    btn.setAttribute("role", "menuitem");
    btn.textContent = item.label;
    if (item.disabled) btn.disabled = true;
    menu.append(btn);
  }
  tabMenuGroupId = groupId;
  tabMenuTab = tab;
  menu.hidden = false;
  positionTabMenu(menu, tab);
}

export function closeGroupTabMenu() {
  if (!tabMenuEl || tabMenuEl.hidden) return false;
  tabMenuEl.hidden = true;
  tabMenuGroupId = "";
  tabMenuTab = null;
  return true;
}

function onTabMenuClick(event) {
  const raw = event?.target;
  const btn = raw && typeof raw.closest === "function" ? raw.closest("[data-group-tab-act]") : null;
  if (!btn || btn.disabled) return;
  const act = btn.dataset?.groupTabAct ?? "";
  const id = tabMenuGroupId;
  const tab = tabMenuTab;
  closeGroupTabMenu();
  handleGroupTabAction(act, id, tab);
}

function handleGroupTabAction(act, id, tab) {
  const current = state.workspaceGroups.find((g) => g.id === id);
  if (!current) return;
  if (act === "rename") {
    startGroupRename(tab, id);
    return;
  }
  if (act === "up" || act === "down") {
    saveWorkspaceGroups(moveWorkspaceGroup(state.workspaceGroups, id, act === "up" ? -1 : 1));
    renderDrawer();
    return;
  }
  if (act === "delete") {
    if (!window.confirm(t("dialogs.groupDeleteConfirm", { name: current.name }))) return;
    saveWorkspaceGroups(deleteWorkspaceGroup(state.workspaceGroups, id));
    renderDrawer();
  }
}

/** 气泡内联重命名：把标签换成 <input>，Enter/失焦提交、Esc 取消、空名不提交（不弹浏览器提示框/中心弹窗）。 */
function startGroupRename(tabEl, groupId) {
  const group = state.workspaceGroups.find((g) => g.id === groupId);
  if (!group || !tabEl) return;
  if (tabEl.querySelector?.(".group-tab-rename-input")) return;
  tabEl.textContent = "";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "group-tab-rename-input";
  input.value = group.name;
  input.setAttribute("aria-label", t("drawer.groupRename"));
  input.spellcheck = false;
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    if (save && String(input.value ?? "").trim()) {
      saveWorkspaceGroups(renameWorkspaceGroup(state.workspaceGroups, groupId, input.value));
    }
    renderDrawer();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault?.();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault?.();
      event.stopPropagation?.();
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));
  tabEl.append(input);
  input.focus();
  input.select?.();
}

/** 已有分组气泡的右键 / 长按（≥ ROW_MENU_LONG_PRESS_MS）锚定菜单接线（dialogs.js#bindDialogs 调一次）。 */
export function bindGroupTabMenu() {
  if (tabMenuBound) return;
  const host = $("workspace-group-tabs");
  if (!host) return;
  tabMenuBound = true;
  let press = null;
  const cancelPress = () => {
    if (press?.timer) clearTimeout(press.timer);
    press = null;
  };
  host.addEventListener("contextmenu", (event) => {
    if (host.hidden) return;
    const hit = groupTabHit(event);
    if (!hit) return;
    event.preventDefault?.();
    cancelPress();
    openTabMenu(hit.tab, hit.group.id);
  });
  host.addEventListener("pointerdown", (event) => {
    if (host.hidden) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const hit = groupTabHit(event);
    if (!hit) return;
    cancelPress();
    const point = { x: event.clientX ?? 0, y: event.clientY ?? 0 };
    press = {
      point,
      timer: setTimeout(() => {
        press = null;
        openTabMenu(hit.tab, hit.group.id);
      }, ROW_MENU_LONG_PRESS_MS),
    };
  });
  host.addEventListener("pointermove", (event) => {
    if (!press) return;
    if (Math.hypot((event.clientX ?? 0) - press.point.x, (event.clientY ?? 0) - press.point.y) > TAB_MENU_MOVE_PX) cancelPress();
  });
  host.addEventListener("pointerup", cancelPress);
  host.addEventListener("pointercancel", cancelPress);
  host.addEventListener("scroll", closeGroupTabMenu);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeGroupTabMenu();
  });
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!tabMenuEl || tabMenuEl.hidden) return;
      if (tabMenuEl.contains?.(event.target)) return;
      closeGroupTabMenu();
    },
    true,
  );
  window.addEventListener("blur", closeGroupTabMenu);
  window.addEventListener("scroll", closeGroupTabMenu, true);
  window.addEventListener("resize", closeGroupTabMenu);
}

/** 逐条校验所选目录（必须是存在且 isDir 的目录）；任一无效 ⇒ 抛 `drawer.groupBadDir`（含 path），不建组。 */
async function validateGroupDirs(rawPaths) {
  const checked = [];
  for (const raw of rawPaths) {
    const path = normalizeWorkspacePath(raw);
    if (!path) throw new Error(t("drawer.groupBadDir", { path: String(raw ?? "") }));
    let payload = null;
    try {
      payload = await api(`${endpointPath("workspace")}?path=${encodeURIComponent(path)}`);
    } catch {
      throw new Error(t("drawer.groupBadDir", { path }));
    }
    if (!payload?.exists || !payload?.isDir) throw new Error(t("drawer.groupBadDir", { path }));
    const canonical = normalizeWorkspacePath(payload.path || path) || path;
    if (!checked.includes(canonical)) checked.push(canonical);
  }
  return checked;
}

/** 把所选目录登记为本地工作区并清掉同路径的 hidden（口径同 actions.js#prepareNewSession）。 */
function registerLocalWorkspaces(paths) {
  const local = addLocalWorkspacePaths(parsePathList(store(SETTINGS_STORE_KEYS.localWorkspaces)), paths);
  store(SETTINGS_STORE_KEYS.localWorkspaces, serializePathList(local));
  const hidden = removeHiddenWorkspacePaths(parsePathList(store(SETTINGS_STORE_KEYS.hiddenWorkspaces)), paths);
  store(SETTINGS_STORE_KEYS.hiddenWorkspaces, serializePathList(hidden));
  state.workspaces = mergeWorkspaceList(state.workspaces, local, hidden);
}

/** 建组收尾：写分组（唯一入口）→ 登记本地工作区 → 切新组 tab（D-N4-1）→ 重画抽屉 / 关层 / 清表单。 */
function applyCreatedGroup(nextGroups, paths, input) {
  saveWorkspaceGroups(nextGroups);
  if (paths.length) registerLocalWorkspaces(paths);
  state.activeWorkspaceGroupTab = nextActiveGroupTabAfterCreate(state.workspaceGroups);
  if (input) input.value = "";
  clearGroupManageError();
  renderDrawer();
  closeGroupModals();
}

/** 带目录的异步提交：全部校验通过才建组；失败保留弹层并显示 `drawer.groupBadDir`（不半成功）。 */
async function submitNewGroupWithDirs(name, picked, input) {
  let paths = [];
  try {
    paths = await validateGroupDirs(picked);
  } catch (err) {
    setGroupManageError(err?.message || t("drawer.groupBadDir", { path: "" }));
    return false;
  }
  if (!paths.length) return false;
  applyCreatedGroup(createWorkspaceGroupWithPaths(state.workspaceGroups, name, paths), paths, input);
  return true;
}

function submitNewGroup(event) {
  event.preventDefault();
  if (creatingGroup) return;
  const input = $("group-manage-new-name");
  const name = input ? input.value : "";
  if (!name.trim()) return;
  clearGroupManageError();
  const picked = selectedGroupDirPaths();
  if (!picked.length) {
    // 未选目录 = 旧行为（只建空组）：同步完成，不引入等待
    applyCreatedGroup(createWorkspaceGroupWithPaths(state.workspaceGroups, name, []), [], input);
    return;
  }
  creatingGroup = true;
  submitNewGroupWithDirs(name, picked, input)
    .catch(() => {
      setGroupManageError(t("drawer.groupBadDir", { path: picked[0] ?? "" }));
    })
    .finally(() => {
      creatingGroup = false;
    });
}

/** dialogs.js#bindDialogs 的事件接线入口（点击/提交仍挂在原 DOM 上，行数留给 dialogs.js）。 */
export const groupDialogHandlers = {
  submitNewGroup,
  chooseMoveGroup,
};
