// 会话偏好与本机状态的小件（排序档/固定/分组/加载更早/新会话徽标）从 sessions.js 拆出：
// sessions.js 撞 800 行模块门；这些函数只读写 state/localStorage 与抽屉重画，不参与会话切换。
import { state, store, STORE_KEYS } from "./state.js";
import { toast } from "./net.js";
import { NEW_BADGE_MS, newRowBadge, nextWorkspaceSortMode, workspaceSortLabel, workspaceSortModeOf } from "./model.js";
import { parsePinned } from "./pins.js";
import { WORKSPACE_PAGE_SIZE } from "./workspaces.js";
import { parseWorkspaceGroups, resolveGroupTab, serializeWorkspaceGroups } from "./workspace-groups.js";
import { applyWorkspaceSortButton, renderDrawer } from "./drawer.js";

/**
 * 工作区排序三档的当前态（ui-r18 T3，X7）：从 localStorage 读一次，坏值回落 interaction。
 * 持久化键是 [STORE_KEYS.workspaceSort]（与安卓 prefs `drawerSortMode` 语义同）。
 */
export function loadWorkspaceSortMode() {
  state.workspaceSortMode = workspaceSortModeOf(store(STORE_KEYS.workspaceSort));
  return state.workspaceSortMode;
}
/**
 * 工作区自定义分组（workspace-groups-r1）：从 localStorage 回放、归一化坏值（不崩不清别的键）。
 * 与安卓 prefs `workspaceGroups` 同口径（workspace-groups.js / WorkspaceGroups.kt）。
 */
export function loadWorkspaceGroupPrefs() {
  state.workspaceGroups = parseWorkspaceGroups(store(STORE_KEYS.workspaceGroups));
  state.activeWorkspaceGroupTab = resolveGroupTab(state.workspaceGroups, state.activeWorkspaceGroupTab);
  return state.workspaceGroups;
}

/** 写回工作区自定义分组（唯一写入口：归一化 → state → localStorage）。 */
export function saveWorkspaceGroups(groups) {
  state.workspaceGroups = Array.isArray(groups) ? groups : [];
  store(STORE_KEYS.workspaceGroups, serializeWorkspaceGroups(state.workspaceGroups));
  state.activeWorkspaceGroupTab = resolveGroupTab(state.workspaceGroups, state.activeWorkspaceGroupTab);
  return state.workspaceGroups;
}

/** 切换下一档 + 写盘 + 重画抽屉（保搜索词与滚动位置，机制同 refreshSessionList）。 */
export function cycleWorkspaceSortMode() {
  const next = nextWorkspaceSortMode(state.workspaceSortMode);
  state.workspaceSortMode = next;
  store(STORE_KEYS.workspaceSort, next);
  applyWorkspaceSortButton();
  renderDrawer();
  // dispatch-r12 §1.2d：排序键常驻长文案已去掉 ⇒ 切换时短暂气泡提示当前档位（约 1.5s 自动消失）。
  toast(workspaceSortLabel(next), 1500);
  return next;
}

/**
 * 一级「加载更早工作区（不活跃 N 个）」：再放下 `WORKSPACE_PAGE_SIZE` 个工作区（dispatch-r11 W2）。
 * `/v1/workspaces?limit=2000` 已一次拉全；热区由 `workspaceHotZone` 按当前排序档前 N ∪ 当日活跃算出
 * （subagent-hotzone-fix-r1），`state.workspaceLimit` 只增不减，显式刷新也保持用户已放下的页。
 */
export function loadMoreWorkspaces() {
  const base = Number(state.workspaceLimit) > 0 ? Number(state.workspaceLimit) : WORKSPACE_PAGE_SIZE;
  state.workspaceLimit = base + WORKSPACE_PAGE_SIZE;
  renderDrawer();
}

/**
 * 给 `session_added` 插入的行挂 `new` 徽标（`NEW_BADGE_MS` = 30s）：
 * 记过期时间戳（调用方随即 renderDrawer 显示徽标）→ 到期再重画一次把徽标摘掉
 * （只重画抽屉，不碰 `#messages` 与滚动位置）。
 */
export function markNewRow(id) {
  state.newRows.set(id, Date.now() + NEW_BADGE_MS);
  setTimeout(() => {
    const expiresAt = state.newRows.get(id);
    if (expiresAt === undefined) return;
    if (newRowBadge(expiresAt)) return;
    state.newRows.delete(id);
    renderDrawer();
  }, NEW_BADGE_MS + 50);
}


/**
 * 固定会话 / 固定工作区（dispatch-r14 W-PIN）：从 localStorage 回放有序列表；坏值由 parsePinned
 * 吃掉（回空表不崩、不清别的数据）。本地 prefs 语义，与安卓 Pins.kt 同口径。
 */
export function loadPinnedPrefsImpl() {
  state.pinnedSessions = parsePinned(store(STORE_KEYS.pinnedSessions));
  state.pinnedWorkspaces = parsePinned(store(STORE_KEYS.pinnedWorkspaces));
  return { pinnedSessions: state.pinnedSessions, pinnedWorkspaces: state.pinnedWorkspaces };
}
