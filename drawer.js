// 抽屉渲染：工作区分组 / 会话行 + 血缘徽标 / 顶栏状态文字与面包屑（只造 DOM，不碰会话生命周期）。
// 为什么单独一个文件：拆前 sessions.js 829 行已顶到 800 行模块门（decouple-r4）——「怎么把抽屉画出来」
// 与「会话怎么加载/切换/已读」是两件事，渲染搬出来，sessions.js 只剩会话生命周期。

import { $, STORE_KEYS, state, store } from "./state.js";
import {
  DEFAULT_WORKSPACE_SORT,
  groupCollapsedText,
  guessHome,
  hasOlderSessions,
  lastSessionCursor,
  LINEAGE_CHILD_SHOW_MAX,
  lineageBadge,
  lineageChildRestText,
  lineageCrumbs,
  newRowBadge,
  normalizeWorkspacePath,
  newestUnreadIdsByWorkspace,
  notifyTagOf,
  sessionBadgeText,
  sessionIndicator,
  shortSessionId,
  sortWorkspaceGroups,
  toggleCollapsedGroup,
  touchRecentWorkspace,
  workspaceHeader,
  workspacePreviewLimit,
  workspaceSortLabel,
  workspaceSortModeOf,
} from "./model.js";
import {
  hasOlderWorkspaces,
  inactiveSectionTitle,
  inactiveWorkspaceGroups,
  workspaceHitGroups,
  workspaceIsInactive,
  workspaceOlderLabel,
  workspaceOnlyGroups,
  workspaceHotZone,
} from "./workspaces.js";
// dispatch-r9 R1 / dispatch-r11 W2：`olderBannerVisible` 是一级提示行显隐判据；组内三态判据 `groupPageOf/groupHasOlderSessions` 同属分页纯函数面。直连叶子模块而不是经 model.js 转出（model.js 已顶 800 行模块门，见 web-modules S2）。
import { groupHasOlderSessions, groupOlderLabel, groupPageOf, olderBannerVisible } from "./model-view.js";
// D11（dispatch-r14 W-MULTI）：会话行多选态的视觉挂载（独立叶子模块，避免 drawer↔selection 成环）。
import { decorateSessionRow } from "./selection-view.js";
// dispatch-r14 W-PIN：固定会话/工作区在抽屉内稳定置顶（纯逻辑在 pins.js，对齐安卓 Pins.kt）。
import { pinnedFirst } from "./pins.js";
// workspace-groups-r1：工作区自定义分组（本地偏好，纯逻辑在 workspace-groups.js，对齐安卓 WorkspaceGroups.kt）。
import {
  ALL_GROUP_TAB,
  activeWorkspaceGroupTab,
  resolveGroupTab,
  workspaceGroupTabs,
  workspaceInGroupTab,
} from "./workspace-groups.js";
import { getLocale, t } from "./i18n.js";
import { formatDateParts, relativeTimeSlot } from "./locale-format.js";
// B-3（platform-intent-r1）：组头指示器判据在模型层叶子 model-indicator.js（A6 DOM-free）；
// 这里只调用，并 re-export 保留既有导入方（live-status.js / 单测）兼容。
import { groupIndicator } from "./model-indicator.js";
export { groupHasActive, groupHasUnread, groupIndicator } from "./model-indicator.js";
// 上行回调（打破 import 环）：这些函数住在更上层（会话生命周期 / 动作 / 弹层）的模块里，
// 静态 import 会成环，改由 app.js 在 boot() 之前用 link() 注入；模块内的调用写法与普通函数完全一致。
let openSession, newSessionIn, toggleGroupMenu, toggleSessionMenu, toggleSessionSelection;
/** 由 app.js 装配：把上层模块的函数注入本模块（boot() 之前一定调用过）。 */
export function link(deps) {
  ({ openSession, newSessionIn, toggleGroupMenu, toggleSessionMenu, toggleSessionSelection } = deps);
}

// ---------- 抽屉搜索：命中判据 + 有界补拉（dispatch-r2 lane W1） ----------
//
// 2026-12-13 用户报「搜 netease 没有匹配的会话」：v0.38.2 只让**工作区汇总**参与匹配
// （`workspaces.js#workspaceHitGroups`），会话行仍然只过滤首屏 `FIRST_PAGE_LIMIT=40` 条 ——
// netease 那三个工作区的会话排在 rank 71 开外，于是「命中了工作区组头、一条会话行都没有」。
// 这里把补拉的**判据**做成纯函数（node 可直接 import 单测，见 `test/web-search-backfill.mjs`），副作用（请求 / 合并 / 重画 / debounce）留在 `sessions.js#scheduleSearchBackfill`。
// 口径：连续两页对本次 query 零新增命中即停；「最多 5 页 / 400 条」任一先到即停；停了就不再自动补。

/** 输入停顿多久才开补拉（≥250 ms：连续敲键期间不许起请求，否则一个词打十次就十次翻页）。 */
export const SEARCH_BACKFILL_DEBOUNCE_MS = 250;

/** 每页会话行数：100 条/页 ⇒ 页上限 5（500 行）比「400 条」晚到，两个上限各自可达、互不遮蔽。 */
export const SEARCH_BACKFILL_PAGE_SIZE = 100;

/** 一次搜索最多补几页。 */
export const SEARCH_BACKFILL_MAX_PAGES = 5;

/** 一次搜索最多补拉多少会话行（含未命中的，它们也要并进列表才能保住 `before` 游标的连续性）。 */
export const SEARCH_BACKFILL_MAX_ROWS = 400;

/** 连续几页零新增命中就停（2 = 只容忍一页「擦肩而过」）。 */
export const SEARCH_BACKFILL_ZERO_STREAK_STOP = 2;

/**
 * 一行的搜索命中判据（**唯一**一份）：名称 / 预览 / cwd 的大小写不敏感子串匹配。
 * `renderDrawer` 的过滤与补拉页的「新增命中」计数都走它，否则两边口径一漂，
 * 就会出现「补拉说命中了、列表却不显示」（或反过来无限补拉）。
 * @param {any} row `/v1/sessions` 行
 * @param {string} needle 搜索词（首尾空白忽略）
 */
export function searchRowMatches(row, needle) {
  const n = String(needle ?? "").trim().toLowerCase();
  if (!n) return false;
  return [row?.name, row?.preview, row?.cwd].filter(Boolean).some((v) => String(v).toLowerCase().includes(n));
}

/**
 * 一次搜索的补拉进度（不可变：每一步都返回新对象，旧对象可安全留作读数/断言）。
 * `cursor` 是自己走的一条游标链，**不从** `state.sessions` 每步反推：补拉中途刷新列表会把
 * `state.sessions` 打回首屏 40 条，反推的话游标会倒退、同一页被打两遍。
 * 起链时给的是「已载入窗口最后一行的 updatedAt」：换一个更长的搜索词不该从 rank 1 重扫一遍
 * （那两页全是已载入的行 ⇒ 新增命中恒 0 ⇒ 于是永远停在窗口边上，更深的命中永远看不到）。
 * @param {string} query 本次搜索词
 * @param {string|null} [cursor] 起链游标（`null` = 从最新一页开始）
 */
export function initialSearchBackfill(query, cursor = null) {
  return { query: String(query ?? ""), pages: 0, rows: 0, hits: 0, zeroStreak: 0, cursor: cursor ?? null, stopped: false, reason: "" };
}

/**
 * 该不该再补一页（纯函数）。停止原因按**优先级**返回，便于读数对齐：
 * 空搜索词 → 已停（不再自动补）→ 连续零新增 → 页上限 → 条数上限 → 继续。
 * @param {ReturnType<typeof initialSearchBackfill>} progress
 * @returns {{proceed:boolean, reason:"backfill"|"empty-query"|"no-new-hits"|"page-cap"|"row-cap"|"exhausted"|"error"}}
 */
export function nextSearchBackfill(progress) {
  const p = progress ?? initialSearchBackfill("");
  if (!String(p.query ?? "").trim()) return { proceed: false, reason: "empty-query" };
  if (p.stopped) return { proceed: false, reason: p.reason || "no-new-hits" };
  if (p.zeroStreak >= SEARCH_BACKFILL_ZERO_STREAK_STOP) return { proceed: false, reason: "no-new-hits" };
  if (p.pages >= SEARCH_BACKFILL_MAX_PAGES) return { proceed: false, reason: "page-cap" };
  if (p.rows >= SEARCH_BACKFILL_MAX_ROWS) return { proceed: false, reason: "row-cap" };
  return { proceed: true, reason: "backfill" };
}

/**
 * 记录一页结果，给出新进度与「本页对本次 query 的新增命中数」。
 * `added` 只数**尚未载入**（`knownIds` 里没有）的命中行：服务端分页重叠、或 3 s 扫描缓存
 * 漂移都可能让同一行出现两遍，按 id 去重才不会把「重复」当成「有新命中」而不停。
 * 空页 ⇒ 服务端没有更早的会话了（`exhausted`），不能再发下一发同样的请求。
 * @param {ReturnType<typeof initialSearchBackfill>} progress
 * @param {Array<any>} pageRows 本页 `/v1/sessions.sessions`
 * @param {Iterable<string>} knownIds 本页之前已载入的会话 id
 * @returns {{progress:ReturnType<typeof initialSearchBackfill>, hits:number, added:number}}
 */
export function recordSearchBackfillPage(progress, pageRows, knownIds = []) {
  const p = progress ?? initialSearchBackfill("");
  const rows = Array.isArray(pageRows) ? pageRows : [];
  const known = new Set(knownIds ?? []);
  let hits = 0;
  let added = 0;
  for (const row of rows) {
    if (!searchRowMatches(row, p.query)) continue;
    hits += 1;
    if (row?.id && !known.has(row.id)) added += 1;
  }
  const next = {
    ...p,
    pages: p.pages + 1,
    rows: p.rows + rows.length,
    hits: p.hits + hits,
    zeroStreak: added > 0 ? 0 : p.zeroStreak + 1,
    cursor: lastSessionCursor(rows) ?? p.cursor,
  };
  if (!rows.length) return { progress: { ...next, stopped: true, reason: "exhausted" }, hits, added };
  const verdict = nextSearchBackfill(next);
  return { progress: verdict.proceed ? next : { ...next, stopped: true, reason: verdict.reason }, hits, added };
}

/** 会话行的更新时间：24h 内走相对时间分档（`locale-format.js#relativeTimeSlot`），更早走日期时刻模板。 */
export function formatTime(iso) {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const slot = relativeTimeSlot(Date.now() - ts);
  if (slot.slot === "justNow") return t("time.justNow");
  if (slot.slot === "minutes") return t("time.minutesAgo", { n: slot.n });
  if (slot.slot === "hours") return t("time.hoursAgo", { n: slot.n });
  return t("time.dateFormat", { ...formatDateParts(ts, getLocale()) });
}

/**
 * 会话行标题：`name || preview` 的首行，没有标题退回短 id。
 * handoff 建出来的会话 preview 就是 kickoff 正文（`【pi:handoff:kickoff】 # <goal>`）：
 * 标签当标题读不出任何信息，取标签后面的目标行（`# <goal>`）；手敲消息原样。
 */
function rowTitle(row) {
  const raw = String(row?.name || row?.preview || "").trim();
  if (!raw) return shortSessionId(row?.id);
  const tag = notifyTagOf(raw);
  return ((tag ? tag.body : raw).split("\n")[0] || raw).trim();
}

/** 会话行的短标签（血缘徽标 / 交棒 toast 共用）：`rowTitle` 截到 20 字。
 * dispatch-r8：导出给 app.js 的 handoff toast 用（同一份行标题口径），不要各自再写一份。 */
export function rowLabel(id, row = null) {
  const found = row ?? state.sessions.find((r) => r.id === id) ?? null;
  return rowTitle(found ?? { id }).slice(0, 20);
}

/**
 * 会话 → 工作区分组（W2）：分组键是**归一化 cwd**（与服务端 `normalizeWorkspacePath` 同一套 POSIX 折叠），
 * 组序交给 model.js 的 `sortWorkspaceGroups(groups, mode, ctx)`（ui-r18 T3 / 跨端 X7）：
 * 最近活跃 / 客户端交互 / 工作区体积三档，未分类固定最后。
 * 组头数字只用服务端 `/v1/workspaces.sessions`（磁盘行数口径）；接口不可达时 `sessions: null`，
 * 渲染端退回本地行数，**绝不**把 `sessions + live` 相加（同一 live 会话在两个计数器里各算一次，WEB-AUDIT P1-1）。
 * @param {Array<any>} sessions `/v1/sessions` 的行
 * @param {Array<any>} [workspaces] `/v1/workspaces.workspaces`（不可达时为空数组）
 * @param {{activePath?:string, recentWorkspaces?:string[], previousOrder?:string[]}} [ctx]
 */
function groupSessions(sessions, workspaces = [], ctx = {}) {
  const byPath = new Map();
  for (const s of sessions) {
    // 「未分类」组用空串当键：没有 cwd 的会话不知道属于哪个工作区（与服务端 `normalizeWorkspacePath` 的丢弃口径同源）
    const path = normalizeWorkspacePath(s.cwd);
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push(s);
  }
  const server = new Map((workspaces ?? []).map((w) => [normalizeWorkspacePath(w?.path), w]));
  const groups = [...byPath.entries()].map(([path, rows]) => {
    const stat = server.get(path) ?? null;
    const newest = rows.reduce((max, row) => Math.max(max, Date.parse(row.updatedAt) || 0), 0);
    return {
      path,
      // 组头/新建会话用的 cwd：未分类组是空串，`workspaceHeader("")` 会给占位文案
      cwd: path,
      rows: pinnedFirst(rows.slice().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)), state.pinnedSessions, (row) => row.id),
      sessions: stat && Number.isFinite(Number(stat.sessions)) ? Number(stat.sessions) : null,
      live: stat && Number.isFinite(Number(stat.live)) ? Number(stat.live) : null,
      lastUsedAt: stat?.lastUsedAt ?? (newest ? new Date(newest).toISOString() : null),
    };
  });
  return sortWorkspaceGroups(groups, ctx.mode ?? DEFAULT_WORKSPACE_SORT, ctx);
}

/** 排序键文案：无障碍名 = `排序：<label>`，tooltip 写清三档与当前档。
 * dispatch-r12 §1.2d：按钮本身只留图标（去掉常驻长文案），文案单一真源仍是 `workspaceSortLabel(mode)`；
 * 切换时由 `sessions.js#cycleWorkspaceSortMode` 弹短暂气泡提示当前档位（约 1.5s）。 */
export function applyWorkspaceSortButton() {
  const btn = $("btn-sort-workspaces");
  if (!btn) return;
  const mode = workspaceSortModeOf(state.workspaceSortMode);
  const label = workspaceSortLabel(mode);
  btn.setAttribute("aria-label", label);
  btn.title = t("drawer.sortTitle", { label });
  btn.dataset.mode = mode;
}

/** 当前会话所在工作区（归一化后）；没有会话/没有 cwd 返回 ""（「未分类」组永远不是 active）。 */
function activeWorkspacePath() {
  const row = state.sessions.find((s) => s.id === state.sessionId);
  return normalizeWorkspacePath(row?.cwd ?? state.session?.cwd ?? "");
}

/**
 * 抽屉行的血缘徽标（r6-compat lane C-W；契约 `.pi/plans/r6-compat/PLAN.md` §3.1）。
 * 文案一律由 `model.js#lineageBadge` 定（单测在 test/web-model.mjs），这里只造 DOM + 点击：
 * - 父徽标（`⇄ 交棒自 <父>` / `⑂ 派生自 <父>`，pi 头的边带「（TUI）」）⇒ 点它切到父会话；
 * - 子徽标（`⇄ 交棒给 N` / `⑂ 派生出 N`）⇒ 点它就地展开子会话清单（≤5 条 + 「还有 N 个」）；
 * - 没有血缘的行返回 null：不画空行、也不画占位。
 * @param {any} row `/v1/sessions` 行（含嵌套 `lineage`）
 * @returns {HTMLElement|null}
 */
function buildLineageLine(row) {
  // 子边的 `relation` 契约里不单给：父会话行（自己没有父边）按子行的关系取，问不到再兜底 fork
  const childRelationOf = (id) => state.sessions.find((r) => r.id === id)?.lineage?.relation ?? null;
  const badge = lineageBadge(row.lineage, { childRelationOf });
  if (!badge) return null;
  const wrap = document.createElement("div");
  wrap.className = "session-lineage";
  if (badge.parent) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "lineage-chip" + (badge.parent.tui ? " tui" : "");
    chip.dataset.act = "lineage-parent";
    chip.dataset.lineageId = badge.parent.id;
    chip.textContent = badge.parent.text;
    chip.title = t("drawer.openParent", { id: badge.parent.id });
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      openSession(badge.parent.id);
    });
    wrap.append(chip);
  }
  if (badge.children) {
    const open = state.expandedLineage.has(row.id);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "lineage-chip children";
    chip.dataset.act = "lineage-children";
    chip.dataset.lineageId = row.id;
    chip.textContent = `${badge.children.text} ${open ? "▴" : "▾"}`;
    chip.setAttribute("aria-expanded", String(open));
    chip.title = open ? t("drawer.collapseChildren") : t("drawer.expandChildren");
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      if (open) state.expandedLineage.delete(row.id);
      else state.expandedLineage.add(row.id);
      renderDrawer();
    });
    wrap.append(chip);
    if (open) {
      const list = document.createElement("div");
      list.className = "lineage-children";
      const shown = badge.children.ids.slice(0, LINEAGE_CHILD_SHOW_MAX);
      for (const childId of shown) {
        const link = document.createElement("button");
        link.type = "button";
        link.className = "lineage-child";
        link.dataset.lineageId = childId;
        link.textContent = rowLabel(childId);
        link.title = t("drawer.openChild", { id: childId });
        link.addEventListener("click", (event) => {
          event.stopPropagation();
          openSession(childId);
        });
        list.append(link);
      }
      const rest = lineageChildRestText(shown.length, badge.children.count);
      if (rest) {
        const more = document.createElement("span");
        more.className = "lineage-rest";
        more.textContent = rest;
        list.append(more);
      }
      wrap.append(list);
    }
  }
  return wrap;
}

/**
 * 抽屉列表的事件委托 + 「按住」跟踪：由 sessions.js#bindSessions 调一次（只绑一次，wire 层装配）。
 *
 * 为什么是委托：`renderDrawer()` 每次都 `#session-list.textContent = ""` 整棵重画，挂在行上的监听
 * 会跟着节点一起消失。稳定的是容器本身（index.html 里的 `#session-list` 不换），所以监听只绑它一个，
 * 行元素只写 `data-cwd` / `data-id`。在抽屉外（关着、没渲染）不可能误触发：委托挂在容器上，
 * 不是 `document`。
 */
export function bindDrawerList() {
  // 按住期间的重建顺延（见 renderDrawer 首段）：捕获阶段记「有指针按着」。
  addEventListener("pointerdown", () => {
    pointerPressed = true;
  }, true);
  addEventListener("pointerup", releasePointerPress, true);
  addEventListener("pointercancel", releasePointerPress, true);
  $("session-list").addEventListener("click", onSessionListClick);
}

/** 抽屉列表里的点击：从 `event.target` 往上找最近的那一种行元素（行内 ⋮ 优先于整行）。 */
function onSessionListClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const add = target.closest(".group-new");
  if (add) {
    event.stopPropagation();
    newSessionIn(add.dataset.cwd);
    return;
  }
  const groupMore = target.closest(".group-more");
  if (groupMore) {
    event.stopPropagation();
    toggleGroupMenu(groupMore);
    return;
  }
  const more = target.closest(".session-more");
  if (more) {
    event.stopPropagation();
    toggleSessionMenu(more, more.dataset.id);
    return;
  }
  const all = target.closest(".show-all");
  if (all) {
    // dispatch-r11 W2：组内「加载更早会话」由 sessions.js#bindSessions 的组内委托发 cwd 分页请求
    if (all.classList.contains("group-older")) return;
    state.expandedGroups.add(all.dataset.cwd ?? "");
    renderDrawer();
    return;
  }
  const item = target.closest(".session-item");
  if (!item) return;
  // D11（dispatch-r14 W-MULTI）：多选态下单击 = 选中/取消（不打开会话，不抢其它语义）
  if (state.sessionSelection) toggleSessionSelection(item.dataset.id);
  else openSession(item.dataset.id);
}

/**
 * 按住跟踪的真因：一次点击的 pointerdown→pointerup 之间把按下目标从文档里摘掉，浏览器就**根本不派发**
 * click（Firefox/Blink 一致；实测见 `test/web-new-session.mjs` 的 H2 对照：换节点后 click 0 次，连
 * `document` 都收不到）。现实里这样的窗口每个都会点击丢：`openDrawer()` → `loadSessions()` 的首次画，
 * 以及会话在跑时每条 `user_message` 触发的 400ms 重建（sessions.js#noteCurrentRead）。
 * 所以按住期间只记一笔，抬起来再补画 —— 委托保证监听不丢，这条保证事件不丢，两者缺一不可。
 */
let pointerPressed = false;
let renderDeferred = false;

/** 抬起/取消：补画一次被顺延的渲染。`setTimeout` 不能省：这次 pointerup 之后浏览器还要在同一个任务里
 *  派发 click，同步重建会把刚救回来的 click 再摘掉一次。 */
function releasePointerPress() {
  if (!pointerPressed) return;
  pointerPressed = false;
  if (!renderDeferred) return;
  renderDeferred = false;
  setTimeout(renderDrawer, 0);
}

/** 抽屉「已标记不活跃」折叠段的本屏展开态：默认收起，不写长期 prefs；搜索非空时强制展开。 */
let inactiveSectionExpanded = false;

/**
 * 分组切换条（workspace-groups-r1 G1/G3）：`全部` + 自定义组（按序）+ `未分组`（有未归属工作区时）
 * + 末尾「管理分组」按钮。只造 DOM；点击由 sessions.js#bindSessions 在稳定容器上委托。
 * 活跃工作区所在 tab 的 chip 挂一个小指示点（不自动切 tab，G3）。
 */
function renderGroupTabs({ searching, activePath, workspaces = [] }) {
  const host = $("workspace-group-tabs");
  if (!host) return;
  host.textContent = "";
  host.hidden = Boolean(searching);
  if (searching) return;
  const tabs = workspaceGroupTabs(state.workspaceGroups, workspaces);
  const current = resolveGroupTab(state.workspaceGroups, state.activeWorkspaceGroupTab);
  const activeTab = activeWorkspaceGroupTab(state.workspaceGroups, activePath);
  for (const tab of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "group-tab" + (tab.id === current ? " active" : "");
    btn.dataset.groupTab = tab.id;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", tab.id === current ? "true" : "false");
    btn.setAttribute("aria-pressed", tab.id === current ? "true" : "false");
    if (tab.kind === "all") btn.textContent = t("drawer.groupAll");
    else if (tab.kind === "ungrouped") btn.textContent = t("drawer.groupUngrouped");
    else btn.textContent = state.workspaceGroups.find((g) => g.id === tab.id)?.name ?? tab.id;
    if (tab.kind !== "all" && tab.id === activeTab) {
      const dot = document.createElement("span");
      dot.className = "group-tab-dot";
      dot.setAttribute("role", "img");
      dot.title = t("drawer.groupActiveHere");
      dot.setAttribute("aria-label", t("drawer.groupActiveHere"));
      btn.append(dot);
    }
    host.append(btn);
  }
  const manage = document.createElement("button");
  manage.type = "button";
  manage.className = "group-tab group-tab-manage";
  manage.textContent = t("drawer.groupManage");
  manage.title = t("drawer.groupManage");
  manage.setAttribute("aria-label", t("drawer.groupManage"));
  host.append(manage);
}

export function renderDrawer() {
  if (pointerPressed) {
    renderDeferred = true;
    return;
  }
  renderDeferred = false;
  const list = $("session-list");
  list.textContent = "";
  const needle = state.search.trim().toLowerCase();
  // 命中判据只有一份（`searchRowMatches`）：补拉页的「新增命中」计数必须与这里同口径。
  const filtered = needle ? state.sessions.filter((s) => searchRowMatches(s, needle)) : state.sessions;

  let groupIndex = 0;
  // home 从 cwd 里认（对齐安卓 guessHome）：网页拿不到服务端 home，认不出来就按原路径画
  const home = guessHome(state.sessions.map((s) => s.cwd));
  // W1：搜索态不截断（对齐安卓 `searchQuery.isBlank()` 的反面）；
  // `state.expandedGroups` 是内存态，刷新页面回到截断态（与安卓导航式二级页的差异见 WEB-AUDIT P1-2）。
  const searching = Boolean(needle);
  const activePath = activeWorkspacePath();
  // workspace-groups-r1：搜索态忽略/隐藏分组 tab（搜索跨全部分组，G4）；非搜索态把选中 tab 归一化。
  const groupTab = searching ? ALL_GROUP_TAB : resolveGroupTab(state.workspaceGroups, state.activeWorkspaceGroupTab);
  // ui-r18 T3（X7）：三档排序都走纯函数；上一版组序作为平手兜底（新组不插队）。
  const sortCtx = {
    mode: state.workspaceSortMode,
    activePath,
    recentWorkspaces: state.recentWorkspaces,
    previousOrder: state.workspaceOrder,
  };
  applyWorkspaceSortButton();
  renderGroupTabs({ searching, activePath, workspaces: state.workspaces.length ? state.workspaces : state.sessions });
  const inGroupTab = (group) => searching || workspaceInGroupTab(state.workspaceGroups, groupTab, group.path);
  const visiblePaths = [];
  const sessionGroups = groupSessions(filtered, state.workspaces, sortCtx);
  // 搜索态：已载入会话里没有、但工作区名/路径命中的工作区也要出现（只带组头，数字取服务端口径）。
  // 2026-12-13 用户报「搜 netease 没有匹配的会话」就是这个缺口：命中工作区的会话排在第 71 名开外，
  // 而首屏只载入 40 条；`state.workspaces`（63 条，一次拉全）此前完全不参与匹配。
  const workspaceHits = searching
    ? workspaceHitGroups(state.workspaces, needle, sessionGroups.map((g) => g.path))
    : [];
  // dispatch-r11 W2：首屏只载入 FIRST_PAGE_LIMIT 条会话，其余工作区从 `/v1/workspaces` 补组头
  // （inactive 工作区仍归折叠段，由 inactiveWorkspaceGroups 收口）。
  const workspaceOnly = searching ? [] : workspaceOnlyGroups(state.workspaces, sessionGroups.map((g) => g.path));
  // 契约 A（mobile-ux-r1）：服务端 `inactive==true` 的工作区收进折叠段，普通分组里不再出现；
  // 数据源只信服务端字段（旧服务端缺该字段 ⇒ 全按 false，不崩、不隐藏）。
  const splitByInactive = (groups) => {
    const active = [];
    const inactive = [];
    for (const group of groups) {
      if (workspaceIsInactive(state.workspaces, group.path)) inactive.push(group);
      else active.push(group);
    }
    return { active, inactive };
  };
  const splitSessions = splitByInactive(sessionGroups);
  const splitHits = splitByInactive(workspaceHits);
  const splitWorkspaceOnly = splitByInactive(workspaceOnly);
  let activeGroups = [...splitSessions.active, ...splitHits.active, ...splitWorkspaceOnly.active];
  // workspace-groups-r1 G3：先按分组 tab 过滤，再排序与固定置顶。
  activeGroups = activeGroups.filter(inGroupTab);
  // 非搜索态把「/v1/workspaces 补出来的组头」并进同一套排序（三档 + 上一版组序兜底）；
  // 搜索态维持既有顺序（会话命中在前、工作区命中在后）。
  if (!searching) activeGroups = pinnedFirst(sortWorkspaceGroups(activeGroups, sortCtx.mode, sortCtx), state.pinnedWorkspaces, (g) => g.path);
  const inactiveGroups = [...splitSessions.inactive, ...splitHits.inactive];
  // 非搜索态：首屏还没载入会话的 inactive 工作区也要在折叠段露面（组头数字取服务端 /v1/workspaces 口径）。
  if (!searching) {
    for (const group of inactiveWorkspaceGroups(state.workspaces, sessionGroups.map((g) => g.path))) {
      inactiveGroups.push(group);
    }
    inactiveGroups.splice(0, inactiveGroups.length, ...inactiveGroups.filter(inGroupTab));
    inactiveGroups.splice(0, inactiveGroups.length, ...pinnedFirst(sortWorkspaceGroups(inactiveGroups, sortCtx.mode, sortCtx), state.pinnedWorkspaces, (g) => g.path));
  }
  const inactiveTotal = inactiveGroups.length;
  // subagent-hotzone-fix-r1：一级热区与当前排序同源（不再用独立 lastUsedAt 切片删当前排序在前的工作区）——
  // 可见 = 当前排序 activeGroups 前 limit 条 ∪ 当日活跃（live>0 / lastUsedAt 同日）∪ activePath；
  // 其余收进一级「加载更早工作区」横幅后面。搜索态不截断。
  const workspaceHot = searching
    ? { visible: activeGroups, hidden: [], dormantHidden: [] }
    : workspaceHotZone(activeGroups, state.workspaceLimit, { nowMs: Date.now(), activePath });
  const hiddenWorkspacePaths = new Set(workspaceHot.hidden.map((group) => normalizeWorkspacePath(group.path)));
  if (!searching && hiddenWorkspacePaths.size) {
    activeGroups = activeGroups.filter((group) => !hiddenWorkspacePaths.has(group.path));
  }
  const dormantHiddenCount = workspaceHot.dormantHidden.length;
  const hasMoreWorkspaces =
    !searching &&
    (workspaceHot.hidden.length > 0 ||
      hasOlderWorkspaces(state.workspaceTotal, workspaceHot.visible.length + inactiveTotal, state.workspaceTruncated));
  // dispatch-r11 D4：读 `state.sessionTruncated` 接入 hasMore 判据（组内没有服务端计数时的回落）。
  const sessionHasOlder = hasOlderSessions(state.sessionTotal, state.sessions.length, state.sessionTruncated);
  if (!filtered.length && !activeGroups.length && !inactiveTotal) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = needle ? t("drawer.emptyMatch") : t("drawer.emptyNone");
    list.append(empty);
  }
  const renderGroup = (group, host) => {
    visiblePaths.push(group.path);
    // 分组头可折叠（R8-F3）：状态按 cwd 存 localStorage，刷新后保持；「未分类」组同权
    // （它的 cwd 是空串，`workspaceHeader("")` 给「(未知工作区)」占位文案）。
    const rowsId = `group-rows-${(groupIndex += 1)}`;
    const groupLabel = group.cwd || t("drawer.uncategorized");
    // 组头数字口径 = 服务端 `sessions`（磁盘行数）或该组 cwd 分页返回的 total；接口不可达才退回本地行数。
    // 两者不混用、不相加（`sessions + live` 会双计在跑的已落盘会话）。
    const page = groupPageOf(state.groupPages, group.cwd);
    // `groupServiceTotal` 保留「服务端计数未知」（= null），给组尾文案区分假计数；
    // `groupTotal` 仅给组头数字用，未知时退回本地行数（旧口径）。
    const groupServiceTotal =
      page.total !== null
        ? page.total
        : group.sessions === null || group.sessions === undefined
          ? null
          : Number.isFinite(Number(group.sessions))
            ? Number(group.sessions)
            : null;
    const groupTotal = groupServiceTotal !== null ? groupServiceTotal : group.sessions ?? group.rows.length;
    const { name: groupName, path: groupPath } = workspaceHeader(group.cwd, home);
    const head = document.createElement("div");
    head.className = "group-title";
    const groupPinned = Boolean(group.path) && state.pinnedWorkspaces.includes(group.path);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "group-toggle";
    toggle.dataset.cwd = group.cwd;
    toggle.setAttribute("aria-controls", rowsId);
    const cwd = document.createElement("span");
    cwd.className = "cwd";
    // 组头文案 = 名称 + `~` 缩写路径（对齐安卓 WorkspaceHeader）；以前是整条绝对路径大写
    cwd.textContent = groupName;
    cwd.title = groupLabel;
    const path = document.createElement("span");
    path.className = "cwd-path";
    path.textContent = groupPath;
    path.title = groupLabel;
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = groupCollapsedText(groupTotal);
    // 组头状态槽位（dispatch-r12 §1.2c，固定 16px 槽位无条件占位）：活跃 ⇒ 蓝转圈；否则已完成未读 ⇒ 绿点；
    // 无状态空槽。旧「绿点闪烁表示活跃」已去掉（绿点只表示已完成且有未读）。
    // dispatch-r13 U4：整表渲染也必须喂完整 state（liveSessions/streaming/sessionId）：
    // 只传 readAt/currentId 会丢 live 快照，活跃会话不在当前行窗口时首屏不亮蓝转圈。
    const indicator = groupIndicator(group, state);
    const activeDot = document.createElement("span");
    activeDot.className =
      "group-live" + (indicator === "streaming" ? " streaming" : indicator === "unread" ? " unread" : "");
    activeDot.title =
      indicator === "streaming" ? t("drawer.groupActive") : indicator === "unread" ? t("drawer.groupUnread") : "";
    activeDot.setAttribute("aria-label", activeDot.title || t("drawer.groupIdle"));
    toggle.append(cwd, path, count, activeDot);
    // 同一仓库直接开新会话：不再弹「再选一次工作区」的表单（目标 cwd 已知）。
    // 行上只写 `data-cwd`，监听挂在稳定的 `#session-list`（见 bindDrawerList）：renderDrawer 每次都把
    // 整棵列表清空重画，行级监听会跟着节点一起没掉（dispatch-r3 WN2 H2）。
    const add = document.createElement("button");
    add.type = "button";
    add.className = "group-new";
    add.dataset.cwd = group.cwd;
    add.textContent = "＋";
    add.title = t("drawer.newSessionIn", { group: groupLabel });
    add.setAttribute("aria-label", t("drawer.newSessionIn", { group: groupLabel }));
    // 工作区组头 ⋮（对齐安卓工作区长按菜单）：复用 openMenuAt(anchor) 定点定位；同一个容器同一个重建窗口
    const more = document.createElement("button");
    more.type = "button";
    more.className = "group-more";
    more.textContent = "⋮";
    more.dataset.cwd = group.cwd;
    more.title = t("drawer.groupMore", { group: groupName });
    more.setAttribute("aria-label", t("drawer.groupMore", { group: groupName }));
    head.append(toggle, add, more);
    // 固定工作区：组头行尾小图钉（android WorkspaceHeader 同位置：⋮ 之后）。
    if (groupPinned) head.append(pinMark("group-pin"));
    host.append(head);

    const rows = document.createElement("div");
    rows.className = "session-group";
    rows.id = rowsId;
    const applyCollapsed = (collapsed) => {
      toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
      toggle.title = collapsed ? t("drawer.groupExpand", { group: groupLabel, count: groupCollapsedText(groupTotal) }) : t("drawer.groupCollapse", { group: groupLabel });
      rows.hidden = collapsed;
    };
    applyCollapsed(state.collapsedGroups.includes(group.cwd));
    toggle.addEventListener("click", () => {
      // ui-r18 T3（X7）：点组头 = 一次客户端交互（interaction 档会把它提到前面）。
      if (group.cwd) state.recentWorkspaces = touchRecentWorkspace(state.recentWorkspaces, group.cwd);
      state.collapsedGroups = toggleCollapsedGroup(state.collapsedGroups, group.cwd);
      store(STORE_KEYS.collapsedGroups, JSON.stringify(state.collapsedGroups));
      applyCollapsed(state.collapsedGroups.includes(group.cwd));
    });
    host.append(rows);

    // 预览分档（W1）：`total` 用本地 rows.length（本组实际能显示的行），与服务端的组头总数不是一个口径；
    // active = 当前会话就在这一组（「未分类」组永远不是 active，对齐安卓 `isNotBlank()` 短路）。
    const active = Boolean(group.cwd) && group.cwd === activePath;
    const limit = state.expandedGroups.has(group.cwd)
      ? Infinity
      : workspacePreviewLimit(group.rows.length, active);
    const truncated = !searching && group.rows.length > limit;
    // dispatch-r11 W2：有服务端更早一页时，组尾入口走 `loadSessions({ older: true, cwd })`（组内分页）；
    // 只剩本地预览截断（服务端已全载入）才退回纯客户端展开。
    const groupOlder = !searching && groupHasOlderSessions(group, page, { globalHasOlder: sessionHasOlder });
    const shown = truncated ? group.rows.slice(0, limit) : group.rows;
    // 绿点口径 = 每工作区最新一条已完成未读（安卓 `newestIdsByWorkspace`）；按**整组**算，
    // 折叠预览截断后不会把「最新那条」换成更旧的未读行。
    const unreadIds = newestUnreadIdsByWorkspace([group], {
      readAtMs: state.readAt,
      currentId: state.sessionId,
    });

    for (const row of shown) {
      const marks = sessionIndicator(row, {
        readAtMs: state.readAt[row.id] ?? 0,
        isCurrent: row.id === state.sessionId,
      });
      const unread = unreadIds.has(row.id);
      const item = document.createElement("div");
      item.className =
        "session-item" +
        (row.id === state.sessionId ? " active" : "") +
        (unread ? " unread" : "");
      // 会话行不再前置状态符号/槽位（用户 2026-12-17 追加）：标题不缩进；仅工作区组头用蓝色转圈，
      // 会话行状态只由副行文字徽标（生成中/待唤醒/不活跃）与未读加粗表达。
      const body = document.createElement("div");
      body.className = "session-body";
      const name = document.createElement("div");
      name.className = "name";
      name.textContent = rowTitle(row);
      const line = document.createElement("div");
      line.className = "line";
      const badge = document.createElement("span");
      // inactive && !live 行（dispatch-r12 U1）：挂「不活跃」徽标（文案单一真源在 model-status.js）
      badge.className = "badge" + (row.live ? " live" : row.inactive === true ? " inactive" : "");
      badge.textContent = sessionBadgeText(row, { streaming: marks.streaming, time: formatTime(row.updatedAt) });
      line.append(badge, document.createTextNode(` ${row.preview || ""}`));
      // `session_added` 刚插进来的行：挂 `new` 徽标 30s（`NEW_BADGE_MS`，过期由定时器重画）
      if (newRowBadge(state.newRows.get(row.id))) {
        const fresh = document.createElement("span");
        fresh.className = "badge new";
        fresh.textContent = "new";
        fresh.title = t("drawer.newBadgeTitle");
        line.append(document.createTextNode(" "), fresh);
      }
      body.append(name, line);
      const lineageLine = buildLineageLine(row);
      if (lineageLine) body.append(lineageLine);
      // 会话行 ⋮（W3）：stopPropagation，点它不触发打开会话（同样交给 bindDrawerList 的委托）
      const rowMore = document.createElement("button");
      rowMore.type = "button";
      rowMore.className = "session-more";
      rowMore.textContent = "⋮";
      rowMore.dataset.id = row.id;
      rowMore.title = t("drawer.rowMore", { name: name.textContent });
      rowMore.setAttribute("aria-label", rowMore.title);
      item.dataset.id = row.id;
      decorateSessionRow(item, { selecting: Boolean(state.sessionSelection), selected: state.selectedSessionIds.has(row.id) });
      item.append(body, rowMore);
      // 固定会话：行尾小图钉（android SessionRow 同语义；放在 ⋮ 之前，不改变状态槽位/标题起点）。
      if (state.pinnedSessions.includes(row.id)) rowMore.before(pinMark("row-pin"));
      rows.append(item);
    }

    if (groupOlder || truncated) {
      // 组尾入口：有更早一页 = 「加载更早会话（x/y）」（服务端 cwd 分页，加载中置灰）；
      // 否则被预览截断 = 「显示全部 N 个会话」（纯客户端展开本组，内存态）。
      const all = document.createElement("button");
      all.type = "button";
      all.className = groupOlder ? "show-all group-older" : "show-all";
      all.dataset.cwd = group.cwd;
      all.disabled = groupOlder && page.loading;
      all.textContent = groupOlder
        ? page.loading
          ? t("common.loading")
          : groupOlderLabel(group.rows.length, groupServiceTotal)
        : t("drawer.showAll", { count: group.rows.length });
      rows.append(all);
    }
  };
  for (const group of activeGroups) renderGroup(group, list);
  if (inactiveTotal) {
    // 默认收起（本屏态，不写 localStorage）；搜索非空时强制展开且可被搜到（契约 A）。
    const expanded = searching || inactiveSectionExpanded;
    const sectionHead = document.createElement("button");
    sectionHead.type = "button";
    sectionHead.className = "inactive-toggle";
    sectionHead.dataset.role = "inactive-toggle";
    sectionHead.setAttribute("aria-expanded", expanded ? "true" : "false");
    sectionHead.textContent = inactiveSectionTitle(inactiveTotal);
    sectionHead.addEventListener("click", () => {
      // 搜索态强制展开（与安卓 Ui.kt 搜索守卫同口径）：点段头不改显示，不做无效重画。
      if (!searching) inactiveSectionExpanded = !inactiveSectionExpanded;
      renderDrawer();
    });
    list.append(sectionHead);
    const sectionBody = document.createElement("div");
    sectionBody.className = "inactive-groups";
    sectionBody.hidden = !expanded;
    list.append(sectionBody);
    for (const group of inactiveGroups) renderGroup(group, sectionBody);
  }
  // ui-r18 T3：记下本次组序，下次渲染作为三档的「上一版相对位置」（新组不插队）。
  // 搜索态不记：否则搜索一次就把「上一版组序」压成命中子集，清空搜索后组序会抖。
  if (!searching) state.workspaceOrder = visiblePaths;

  // 一级横幅：dispatch-r11 D2/W2 —— 改语义为「加载更早工作区（不活跃 N 个）」（会话翻页已下沉到组内）。
  // 隐藏单位仍是整行 `#load-older-row`（右侧 ×）；`dismissed` 只在显式刷新与搜索词变化时清（D3）。
  const older = $("btn-load-older");
  if (older) {
    const row = $("load-older-row");
    const visible = olderBannerVisible({
      hasMore: hasMoreWorkspaces,
      loading: false,
      dismissed: state.olderBannerDismissed,
      searching,
    });
    if (row) row.hidden = !visible;
    older.disabled = false;
    older.textContent = workspaceOlderLabel(dormantHiddenCount);
  }
  // 行集变了 ⇒ 面包屑可能补齐了更上层祖先（父会话行刚载入）
  renderSessionCrumbs();
}

/**
 * 顶栏 `#session-sub` 的状态文字。面包屑是它的**兄弟节点**（`#session-crumbs`），
 * 所以状态文字一律写 `#session-sub-text`，不能 `textContent =` 掉整行（那会把面包屑一起清掉）。
 */
export function setSubText(text) {
  const el = $("session-sub-text");
  if (el) el.textContent = text ?? "";
}

/**
 * 顶栏血缘面包屑（r6-compat lane C-W）：`祖先 › 父 › 当前`，最多 3 段、更多祖先折叠成行首 `…`。
 * 父链完全由抽屉里已载入行的 `lineage.parentId` 走（`model.js#lineageCrumbs` 是纯函数），
 * 每段可点跳转（当前段是纯文本，不冒充链接）。没有父链 ⇒ 整块 `hidden`，不占行高。
 */
export function renderSessionCrumbs() {
  const box = $("session-crumbs");
  if (!box) return;
  box.textContent = "";
  const crumbs = lineageCrumbs(state.sessionId, (id) => state.sessions.find((r) => r.id === id));
  box.hidden = crumbs.length === 0;
  if (!crumbs.length) return;
  crumbs.forEach((seg, i) => {
    if (i) box.append(document.createTextNode("›"));
    if (seg.ellipsis || !seg.id) {
      const dots = document.createElement("span");
      dots.className = "crumb-ellipsis";
      dots.textContent = seg.label;
      box.append(dots);
      return;
    }
    if (seg.current) {
      const cur = document.createElement("span");
      cur.className = "crumb current";
      cur.setAttribute("aria-current", "page");
      cur.textContent = seg.label;
      box.append(cur);
      return;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "crumb";
    btn.dataset.crumbId = seg.id;
    btn.textContent = seg.label;
    btn.title = t("drawer.jumpTo", { id: seg.id });
    btn.addEventListener("click", () => {
      openSession(seg.id);
    });
    box.append(btn);
  });
}

/**
 * 「已固定」标记（web-pin-menu-r1 U1）：对齐安卓 `Ui.kt` 的 PushPin 行尾徽标（工作区组头 13dp /
 * 会话行 12dp，primary 色，`contentDescription = ui.pinned` = 已固定）。只造 DOM、不改排序/分组；
 * 尺寸与颜色落在 style.css 的 `.pin-mark`（不挤标题：行主体仍 flex:1 + min-width:0 + ellipsis）。
 * @param {"group-pin"|"row-pin"} kind
 * @returns {HTMLElement}
 */
function pinMark(kind) {
  const wrap = document.createElement("span");
  wrap.className = `pin-mark ${kind}`;
  wrap.setAttribute("role", "img");
  wrap.title = t("pins.pinned");
  wrap.setAttribute("aria-label", t("pins.pinned"));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  // Material push_pin（与安卓 Icons.Outlined.PushPin 同一语义）
  path.setAttribute("d", "M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z");
  svg.append(path);
  wrap.append(svg);
  return wrap;
}
