// 工作区自定义分组（PLAN workspace-groups-r1）：纯逻辑、本地偏好（对齐 pins 口径），
// 与安卓 `WorkspaceGroups.kt` 逐条同口径。
// 存储形状：{"version":1,"groups":[{"id":"g1","name":"工作","paths":["/abs/a"]}]}（有序）。
// 不变量：id 唯一且非空；同一 canonical 工作区路径至多属于一个分组；坏值归一化不崩、不丢路径。
"use strict";

import { normalizeWorkspacePath } from "./workspaces.js";

/** 「全部」虚拟 tab id（避免与真实分组 id 相撞）。 */
export const ALL_GROUP_TAB = "__all__";
/** 「未分组」虚拟 tab id。 */
export const UNGROUPED_GROUP_TAB = "__ungrouped__";

function cleanName(raw) {
  return typeof raw === "string" ? raw.trim() : "";
}

function cleanId(raw) {
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * 归一化分组表（纯函数，不改入参）：坏元素丢弃、重复 id 丢弃（保首次）、
 * 跨组重复路径保留首次出现的组、路径经 normalizeWorkspacePath 归一且组内去重。
 * @param {any} raw 已解析对象（`{version,groups}` 或直接 groups 数组）
 * @returns {Array<{id:string,name:string,paths:string[]}>}
 */
export function normalizeWorkspaceGroups(raw) {
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.groups) ? raw.groups : [];
  const seenIds = new Set();
  const claimed = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = cleanId(item.id);
    if (!id || seenIds.has(id)) continue;
    const name = cleanName(item.name) || id;
    const paths = [];
    for (const p of Array.isArray(item.paths) ? item.paths : []) {
      const path = normalizeWorkspacePath(p);
      if (!path || claimed.has(path) || paths.includes(path)) continue;
      paths.push(path);
    }
    seenIds.add(id);
    for (const path of paths) claimed.add(path);
    out.push({ id, name, paths });
  }
  return out;
}

/** 解析 localStorage 里的 JSON 串：坏值/缺失 → 空表（不清别人的数据、不崩）。 */
export function parseWorkspaceGroups(text) {
  if (typeof text !== "string") return [];
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    return normalizeWorkspaceGroups(JSON.parse(trimmed));
  } catch {
    return [];
  }
}

/** [normalizeWorkspaceGroups] 的逆：写成 `{version:1,groups:[...]}` JSON 串。 */
export function serializeWorkspaceGroups(groups) {
  return JSON.stringify({ version: 1, groups: normalizeWorkspaceGroups(groups) });
}

/** 该工作区路径所属分组 id；未归属 / 空路径 → `""`。 */
export function groupOfWorkspace(groups, rawPath) {
  const path = normalizeWorkspacePath(rawPath);
  if (!path) return "";
  for (const group of normalizeWorkspaceGroups(groups)) {
    if (group.paths.includes(path)) return group.id;
  }
  return "";
}

/** 工作区是否属于某 tab 的可见集合（ALL / UNGROUPED / 自定义组 id）。 */
export function workspaceInGroupTab(groups, tabId, rawPath) {
  if (tabId === ALL_GROUP_TAB) return true;
  const id = groupOfWorkspace(groups, rawPath);
  if (tabId === UNGROUPED_GROUP_TAB) return id === "";
  return id === tabId;
}

/**
 * 把工作区移到指定分组（幂等；`targetGroupId === ""` = 移出到未分组）。
 * 先剥旧组再加新组；目标组不存在时等同移出；空路径不改表。
 */
export function moveWorkspaceToGroup(groups, rawPath, targetGroupId) {
  const path = normalizeWorkspacePath(rawPath);
  const base = normalizeWorkspaceGroups(groups);
  if (!path) return base;
  const target = cleanId(targetGroupId);
  const exists = target !== "" && base.some((g) => g.id === target);
  const stripped = base.map((g) => ({ id: g.id, name: g.name, paths: g.paths.filter((p) => p !== path) }));
  if (!exists) return stripped;
  return stripped.map((g) => (g.id === target ? { ...g, paths: [...g.paths, path] } : g));
}

/** 生成不与现有 id 冲突的新分组 id（`g1`、`g2`…）。 */
function nextGroupId(groups) {
  const used = new Set(groups.map((g) => g.id));
  let max = 0;
  for (const g of groups) {
    const m = /^g(\d+)$/.exec(g.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  let n = max + 1;
  while (used.has(`g${n}`)) n += 1;
  return `g${n}`;
}

/** 新建分组（空名忽略；追加到末尾）。 */
export function createWorkspaceGroup(groups, name) {
  const base = normalizeWorkspaceGroups(groups);
  const clean = cleanName(name);
  if (!clean) return base;
  return [...base, { id: nextGroupId(base), name: clean, paths: [] }];
}

/** 重命名分组（空名 / 不存在不改表）。 */
export function renameWorkspaceGroup(groups, id, name) {
  const base = normalizeWorkspaceGroups(groups);
  const clean = cleanName(name);
  const target = cleanId(id);
  if (!clean || !target) return base;
  return base.map((g) => (g.id === target ? { ...g, name: clean } : g));
}

/** 删除分组（不丢路径：其路径回到未分组；不存在的 id 不改表）。 */
export function deleteWorkspaceGroup(groups, id) {
  const base = normalizeWorkspaceGroups(groups);
  const target = cleanId(id);
  if (!target) return base;
  return base.filter((g) => g.id !== target);
}

/** 调整分组顺序：`delta` = -1 上移 / +1 下移（越界 / 不存在原样返回）。 */
export function moveWorkspaceGroup(groups, id, delta) {
  const base = normalizeWorkspaceGroups(groups);
  const target = cleanId(id);
  const step = Number(delta) < 0 ? -1 : Number(delta) > 0 ? 1 : 0;
  const from = base.findIndex((g) => g.id === target);
  if (from < 0 || !step) return base;
  const to = from + step;
  if (to < 0 || to >= base.length) return base;
  const out = base.slice();
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

/**
 * 分组切换条的 tab 列表（有序）：全部 → 自定义组（按序）→ 未分组（仅当存在未归属工作区时）。
 * `workspaces` 只需要带 `path` 的数组（`/v1/workspaces` 或本地工作区列表均可）。
 * @returns {Array<{id:string, kind:"all"|"group"|"ungrouped", path:boolean}>}
 */
export function workspaceGroupTabs(groups, workspaces = []) {
  const base = normalizeWorkspaceGroups(groups);
  const tabs = [{ id: ALL_GROUP_TAB, kind: "all" }];
  for (const g of base) tabs.push({ id: g.id, kind: "group" });
  const paths = (Array.isArray(workspaces) ? workspaces : [])
    .map((w) => normalizeWorkspacePath(typeof w === "string" ? w : w?.path))
    .filter(Boolean);
  const grouped = new Set(base.flatMap((g) => g.paths));
  if (paths.some((p) => !grouped.has(p))) tabs.push({ id: UNGROUPED_GROUP_TAB, kind: "ungrouped" });
  return tabs;
}

/** 当前活跃工作区所在 tab id（用于在对应 chip 上给指示点）；空路径 → `""`。 */
export function activeWorkspaceGroupTab(groups, rawPath) {
  const path = normalizeWorkspacePath(rawPath);
  if (!path) return "";
  return groupOfWorkspace(groups, path) || UNGROUPED_GROUP_TAB;
}

/** 当前选中的 tab 是否仍有效（组被删 / 坏值 ⇒ 回落 ALL）。 */
export function resolveGroupTab(groups, tabId) {
  if (tabId === ALL_GROUP_TAB || tabId === UNGROUPED_GROUP_TAB) return tabId;
  const base = normalizeWorkspaceGroups(groups);
  return base.some((g) => g.id === tabId) ? tabId : ALL_GROUP_TAB;
}
