// 工作区自定义分组弹层（workspace-groups-r1 G5/G6/G7 + N4 user-todo-20261220-r2）：
//   - 「移动到分组」弹层（点项即选）；
//   - 分组管理弹层（改名 / 上移下移 / 删除二次确认 / 新建）；`createOnly` = 顶栏「新建分组」只开新建表单；
//   - N4：新建表单带「目录多选」（group-dir-picker.js）；提交时逐条校验目录（`GET /v1/workspace?path=`），
//     任一无效就中止并提示 `drawer.groupBadDir`（不半成功）；通过后建组（剥旧组）+ 登记本地工作区（清 hidden）
//     + 切新组 tab（PLAN D-N4-1）。纯逻辑在 workspace-groups.js / workspaces.js，这里只做 DOM 与 IO。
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

/** 「移动到分组」弹层的目标 cwd。 */
let moveGroupCwd = "";

/** 分组管理弹层模式：true = 只显示「新建分组」表单（顶栏新建按钮进入）；false = 完整管理。 */
let groupManageCreateOnly = false;

/** 提交在飞闸：目录校验是 async（逐个请求 `/v1/workspace?path=`），连点不许建出两个组。 */
let creatingGroup = false;

function openModal(id) {
  const el = $(id);
  if (el) el.hidden = false;
}

function closeModal(id) {
  const el = $(id);
  if (el) el.hidden = true;
}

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
  groupManageCreateOnly = false;
  creatingGroup = false;
  clearGroupManageError();
  closeGroupDirPicker();
}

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

/** 分组弹层：默认完整管理（改名 / 上移下移 / 删除二次确认 / 新建）；`createOnly` 只开新建表单（带 N4 目录多选）。 */
export function openGroupManageDialog(options = {}) {
  groupManageCreateOnly = Boolean(options?.createOnly);
  creatingGroup = false;
  clearGroupManageError();
  const title = $("group-manage-title");
  if (title) title.textContent = t(groupManageCreateOnly ? "drawer.groupCreate" : "drawer.groupManage");
  const list = $("group-manage-list");
  if (list) {
    list.hidden = groupManageCreateOnly;
    if (!groupManageCreateOnly) renderGroupManageList();
  }
  const input = $("group-manage-new-name");
  if (input) input.value = "";
  // N4：目录多选区只在「新建分组」模式显示（完整管理模式不选目录）
  if (groupManageCreateOnly) openGroupDirPicker();
  else closeGroupDirPicker();
  openModal("group-manage-modal");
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
  if (groupManageCreateOnly) {
    renderDrawer();
    closeGroupModals();
    return;
  }
  renderGroupManageList();
  renderDrawer();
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
  onGroupManageClick,
  submitNewGroup,
  chooseMoveGroup,
};
