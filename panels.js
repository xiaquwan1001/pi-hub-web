// 面板与外围：设置面、存活上限、更新提示、首次运行向导、子代理面板、主题与字号。

import { $, state, store, STORE_KEYS } from "./state.js";
import { api, toast } from "./net.js";
import { endpointPath } from "./protocol-path.js";
import { closeOpsPanel, loadOpsPanel, markOpsOperatorDenied, openOpsPanel, opsIsOperatorKnown, probeOpsOperator } from "./ops-panel.js";
import { clearHistoryCaches, progressRemeasure } from "./timeline.js";
import { applySession, loadSessions, openSession, postSessionInactive } from "./sessions.js";
import { renderDrawer } from "./drawer.js";
import { renderAttachments, renderSendMode } from "./composer.js";
import { applyI18nDom, LOCALE_MODES, normalizeLocaleMode, setLocale, t, tError } from "./i18n.js";
// 子代理只读会话页（lane W）：panels 只负责「这一行能不能点」，打开/轮询/关闭都是 subagent.js 的事。
// 方向只能是 panels → subagent（单向）：反过来就是环。
import { closeChildSession, openChildSession, syncChildSession } from "./subagent.js";
import {
  firstRunGuide,
  FONT_SCALE_CHOICES,
  fontScaleZoom,
  formatUptime,
  HISTORY_CACHE_PREFIX,
  liveLivenessOf,
  normalizeFontScale,
  normalizeOrigin,
  normalizeTheme,
  releaseView,
  shouldAutoCheckUpdate,
  SUBAGENT_FAILURE_STATE,
  subagentBadgeText,
  subagentPanelView,
  THEME_CHOICES,
  thinkingLevelLabel,
  updateBannerView,
} from "./model.js";

// 上行回调（打破 import 环）：这些函数住在更上层的模块里，静态 import 会成环，
// 改由 app.js 在 boot() 之前用 link() 注入；模块内的调用写法与普通函数完全一致。
let anchoredMenu, closeAnchoredMenu, openMenuAt;

/** 由 app.js 装配：把上层模块的函数注入本模块（boot() 之前一定调用过）。 */
export function link(deps) {
  ({ anchoredMenu, closeAnchoredMenu, openMenuAt } = deps);
}

export async function loadThinking(id) {
  // 必须先问 /state：`GET /v1/sessions/:id/thinking` 走 requireLive ⇒ 非 live 会话会被**spawn** 出来，
  // 只为读一个档位列表就起一个 pi 子进程（占 MAX_LIVE 槽、抢会话锁），绝不划算。所以保持串行。
  const info = await api(endpointPath("session-state", { id })).catch(() => null);
  // 非 live 会话不会收到 SSE `ready` 帧（那一帧只在 spawn 时发），模型/工作区展示
  // 只能靠这里补：不补就留在「模型…」占位（R5 实测）。已打开的会话幂等。
  if (info?.state) applySession(info.state);
  const live = info?.live === true;
  const data = live ? await api(endpointPath("session-thinking-get", { id })) : await api(endpointPath("thinking-defaults"));
  state.levels = data?.levels ?? [];
  state.level = data?.level ?? null;
  const select = $("thinking-select");
  select.textContent = "";
  for (const level of state.levels) {
    const option = document.createElement("option");
    // value 保持原始 level（POST /thinking 认它）；只把 label 本地化成 关/极简/低/中/高
    option.value = level;
    option.textContent = thinkingLevelLabel(level);
    select.append(option);
  }
  if (state.level) select.value = state.level;
}

// ---------- 设置面（X4：字号 / 主题 / 本地缓存 / 服务端地址） ----------

export function applyTheme() {
  const mode = normalizeTheme(store(STORE_KEYS.theme));
  document.documentElement.dataset.theme = mode;
}

export function applyFontScale() {
  const mode = normalizeFontScale(store(STORE_KEYS.fontScale));
  document.documentElement.dataset.font = mode;
  document.documentElement.style.setProperty("--message-zoom", String(fontScaleZoom(mode)));
  // 字号档位改的是 .messages 的 zoom：行高跟着变，高度表与轨道位置都要重量
  progressRemeasure();
}

/** 首屏定屏（与 applyTheme/applyFontScale 同批）：落语言偏好 → <html lang> + manifest → 静态 DOM。 */
export function applyLocale() {
  setLocale(store(STORE_KEYS.locale) ?? "follow");
  applyI18nDom();
}

/** 切换语言后重渲染可见面（设置/抽屉/输入栏）；不 reload、不动在途会话。 */
function rerenderLocaleSurfaces() {
  renderSettings();
  renderDrawer();
  renderSendMode();
  renderAttachments();
}

function historyCacheStats() {
  let count = 0;
  let bytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(HISTORY_CACHE_PREFIX)) continue;
      count += 1;
      bytes += (localStorage.getItem(key) || "").length;
    }
  } catch {
    // 隐私模式
  }
  return { count, bytes };
}

function formatBytes(bytes) {
  const v = Number(bytes) || 0;
  if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${v} B`;
}

function buildChips(container, choices, current, onPick) {
  container.textContent = "";
  for (const [value, label] of choices) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip" + (value === current ? " active" : "");
    chip.dataset.value = value;
    chip.textContent = label;
    chip.setAttribute("aria-pressed", value === current ? "true" : "false");
    chip.addEventListener("click", () => onPick(value));
    container.append(chip);
  }
}

const FONT_LABEL_KEYS = { small: "settings.fontSmall", normal: "settings.fontNormal", large: "settings.fontLarge", xlarge: "settings.fontXLarge", xxlarge: "settings.fontXXLarge" };
const THEME_LABEL_KEYS = { auto: "settings.themeAuto", light: "settings.themeLight", dark: "settings.themeDark" };
const LOCALE_LABEL_KEYS = { follow: "settings.localeFollow", "zh-CN": "settings.localeZhCn", en: "settings.localeEn" };

function localizedChoices(pairs, labelKeys) {
  return pairs.map(([value]) => [value, t(labelKeys[value] ?? value)]);
}

export function renderSettings() {
  buildChips($("font-scale-chips"), localizedChoices(FONT_SCALE_CHOICES, FONT_LABEL_KEYS), normalizeFontScale(store(STORE_KEYS.fontScale)), (value) => {
    store(STORE_KEYS.fontScale, value);
    applyFontScale();
    renderSettings();
  });
  buildChips($("theme-chips"), localizedChoices(THEME_CHOICES, THEME_LABEL_KEYS), normalizeTheme(store(STORE_KEYS.theme)), (value) => {
    store(STORE_KEYS.theme, value);
    applyTheme();
    renderSettings();
  });
  buildChips($("locale-chips"), localizedChoices(LOCALE_MODES.map((v) => [v]), LOCALE_LABEL_KEYS), normalizeLocaleMode(store(STORE_KEYS.locale)), (value) => {
    store(STORE_KEYS.locale, value);
    applyLocale();
    rerenderLocaleSurfaces();
  });
  $("settings-origin").textContent = t("settings.originCurrent", { origin: location.origin });
  const stats = historyCacheStats();
  $("settings-cache").textContent = stats.count
    ? t("settings.cacheStats", { count: stats.count, bytes: formatBytes(stats.bytes) })
    : t("settings.cacheEmpty");
  applyMaxLiveOperatorGate();
  renderServerInfo();
}

/**
 * 设置面板「关于 / 服务端」（只读）：版本 / 运行时长 / 监听地址 / live 与中断会话数，
 * 全部来自 `/v1/update` 与 `/v1/health` 字段；写操作（重启/更新）只在手机 App 与 CLI 里做。
 */
async function renderServerInfo() {
  const line = $("settings-server");
  const title = $("settings-notes-title");
  const list = $("settings-notes");
  line.textContent = t("settings.serverReading");
  title.textContent = "";
  fillNotes(list, []);
  try {
    const [update, health] = await Promise.all([api(endpointPath("update-check")).catch(() => null), api(endpointPath("health")).catch(() => null)]);
    const view = releaseView(update, health);
    const parts = [t("settings.serverVersion", { version: view.version ?? "?" })];
    const uptime = formatUptime(view.startedAt);
    if (uptime) parts.push(t("settings.serverUptime", { uptime }));
    if (view.listen?.host) parts.push(t("settings.serverListen", { host: view.listen.host, port: view.listen.port ?? "?" }));
    if (view.liveSessions !== null) parts.push(t("settings.serverLiveSessions", { count: view.liveSessions }));
    if (view.interrupted !== null) parts.push(t("settings.serverInterrupted", { count: view.interrupted }));
    line.textContent = parts.join(" · ");
    // 本版更新段直接用 `/v1/update` 的 server.currentNotes（旧服务端没有它就只显示版本号）。
    const currentNotes = update?.server?.currentNotes ?? null;
    if (currentNotes?.date) title.textContent = t("settings.notesTitleWithDate", { version: currentNotes.version, date: currentNotes.date });
    else if (currentNotes) title.textContent = t("settings.notesTitleWithVersion", { version: currentNotes.version });
    else if (view.version) title.textContent = t("settings.notesTitleWithVersion", { version: view.version });
    else title.textContent = t("settings.notesTitlePlain");
    fillNotes(list, currentNotes?.items ?? view.items);
  } catch {
    line.textContent = t("settings.serverFailed");
  }
}

// ---------- 服务端设置：同时存活会话上限（settings.json / PI_HUB_MAX_LIVE） ----------

const MAX_LIVE_SOURCE_LABEL = { settings: "settings.json", env: "PI_HUB_MAX_LIVE" };
const maxLiveSourceLabel = (source) => (source === "default" ? t("settings.maxLiveSourceDefault") : MAX_LIVE_SOURCE_LABEL[source] ?? source);

/** 上次问 /v1/settings 的时间：会话栏徽标按需刷新，不跟着每条事件抖。 */
export let liveLimitAt = 0;

/** 把 /v1/settings 的视图落到会话栏徽标 + 设置面板（两处读同一份数据，不各算一套）。 */
export function applyLiveLimit(view) {
  if (!view?.effective) return;
  const cap = Number(view.effective.value);
  const count = Number(view.live?.count ?? 0);
  const capLabel = cap > 0 ? String(cap) : t("settings.maxLiveUnlimited");
  const slot = $("live-slot");
  if (slot) {
    slot.hidden = !state.sessionId;
    slot.textContent = `${count}/${capLabel}`;
    slot.title = t("settings.liveSlotTitle", { count, cap: capLabel, source: maxLiveSourceLabel(view.effective.source) });
    slot.setAttribute("aria-label", t("settings.liveSlotAria", { count, cap: capLabel }));
    slot.classList.toggle("full", cap > 0 && count >= cap);
  }
  const status = $("settings-maxlive-status");
  if (status) {
    const source = maxLiveSourceLabel(view.effective.source);
    const err = view.error ? ` · WARN ${view.error}` : "";
    status.textContent = t("settings.maxLiveStatus", { cap: capLabel, source, count, file: view.file ?? "settings.json", err });
  }
  const input = $("settings-maxlive-input");
  if (input && document.activeElement !== input) input.value = String(cap);
}

/**
 * Q7/P1-2 降级：未授权（非 operator）时把 maxLive 保存控件置灰，并常驻主机侧授权引导文案；
 * `opsIsOperatorKnown() === false` 由 `probeOpsOperator()` 探测得到，未知（旧 hub/未探测）不置灰。
 */
function applyMaxLiveOperatorGate() {
  const denied = opsIsOperatorKnown() === false;
  const input = $("settings-maxlive-input");
  const submit = $("settings-maxlive-form")?.querySelector('button[type="submit"]');
  const hint = $("settings-maxlive-op-hint");
  if (input) input.disabled = denied;
  if (submit) submit.disabled = denied;
  if (hint) {
    hint.textContent = denied ? t("settings.operatorRequiredHint") : "";
    hint.hidden = !denied;
  }
}

/** 活跃会话清单（N/M 徽标的弹层）：把「数字」变成「哪几个」，行可点直接跳过去。 */
function liveRowState(row) {
  // 判活细粒度状态（dispatch-r12 U4）：active/生成中 优先；idle+parked ⇒ 待唤醒；其余 live ⇒ 运行中。
  const liveness = liveLivenessOf({ ...row, live: true });
  return liveness === "active" ? t("settings.liveStateActive") : liveness === "parked" ? t("settings.liveStateParked") : t("settings.liveStateRunning");
}

/** 清单行的显示名（与抽屉行同一套回退：name → 首条用户消息 → cwd 末段 → id 前 8 位）。 */
function liveRowName(row) {
  return (
    row.name ||
    row.firstUserText ||
    String(row.cwd ?? "").split("/").filter(Boolean).pop() ||
    String(row.id ?? "").slice(0, 8)
  );
}

/**
 * 回收槽位（dispatch-r12 U1，契约 §1.1）：`POST /v1/sessions/:id/inactive {inactive:true}`
 * —— 写入会话级不活跃标记 + 停掉该会话 live 进程（只 stop 不删文件、不发 session_deleted）。
 * 成功后刷新 live 清单（菜单还开着就地重画）与 `/v1/settings` 计数，并 toast 说清做了什么。
 * @param {string} id 会话 id
 * @param {HTMLElement|null} [button] 触发按钮（请求期间置灰防连点）
 */
export async function reclaimSessionSlot(id, button = null) {
  if (!id) return false;
  const menu = $("live-menu");
  const anchor = anchoredMenu.anchor;
  if (button) button.disabled = true;
  try {
    await postSessionInactive(id, true);
  } catch (err) {
    if (button) button.disabled = false;
    const denied = err?.code === "operator_required";
    if (denied) {
      markOpsOperatorDenied();
      applyMaxLiveOperatorGate();
    }
    toast(denied ? t("error.operator_required") : t("settings.reclaimFailed", { message: tError(err) }));
    return false;
  }
  // 计数（活跃会话 N/M）与抽屉行（live:false + 不活跃徽标）都跟着变：settings 强制刷一次，列表交给 SSE/兜底重拉
  await Promise.all([refreshLiveSettings({ force: true }), loadSessions().catch(() => {})]);
  // 菜单还开着（同一个锚点）就原地重画清单：被回收的那行应当消失
  if (menu && anchor && anchoredMenu.el === menu && anchoredMenu.anchor === anchor) await fillLiveMenu(anchor);
  toast(t("settings.reclaimDone", { id: id.slice(0, 8) }));
  return true;
}

/** live 清单取数 + 落内容；`toggleLiveMenu` 与「回收槽位」后的就地重画共用同一条路。 */
async function fillLiveMenu(anchor) {
  const menu = $("live-menu");
  try {
    const [data] = await Promise.all([api(`${endpointPath("sessions-list")}?live=1`), probeOpsOperator()]);
    // 请求途中菜单可能被关掉/改挂：只在它还挂在同一个锚点上时落内容
    if (anchoredMenu.el === menu && anchoredMenu.anchor === anchor) {
      renderLiveMenu(data?.sessions ?? []);
      // 落点是在「读取中…」的尺寸上算的：内容真填进来后重量一次，避免长清单溢出视口
      openMenuAt(menu, anchor);
    }
  } catch (err) {
    if (anchoredMenu.el === menu) $("live-menu-list").textContent = t("settings.liveMenuFailed", { message: tError(err) });
  }
}

function renderLiveMenu(rows) {
  const list = $("live-menu-list");
  list.textContent = "";
  const live = Array.isArray(rows) ? rows : [];
  $("live-menu-count").textContent = live.length ? `（${live.length}）` : "";
  if (!live.length) {
    const empty = document.createElement("div");
    empty.className = "live-menu-empty";
    empty.textContent = t("settings.liveMenuEmpty");
    list.append(empty);
    return;
  }
  for (const row of live) {
    // 行容器是 div：里面是「打开会话」的按钮 + 「回收槽位」的兄弟按钮（不能把 button 套进 button）
    const item = document.createElement("div");
    item.className = "live-menu-item" + (row.id === state.sessionId ? " active" : "");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "live-menu-open";
    const dot = document.createElement("span");
    dot.className = "live-dot" + (liveRowState(row) === t("settings.liveStateActive") ? " busy" : "");
    const body = document.createElement("span");
    body.className = "live-menu-body";
    const name = document.createElement("span");
    name.className = "live-menu-name";
    name.textContent = liveRowName(row);
    const meta = document.createElement("span");
    meta.className = "live-menu-meta";
    meta.textContent = [liveRowState(row), row.cwd].filter(Boolean).join(" · ");
    body.append(name, meta);
    open.append(dot, body);
    open.title = `${name.textContent}（${row.id}）`;
    open.addEventListener("click", () => {
      closeAnchoredMenu();
      openSession(row.id);
    });
    // 回收槽位（U1）：点它只回收、不打开会话（兄弟按钮 + stopPropagation 双保险）
    const reclaim = document.createElement("button");
    reclaim.type = "button";
    reclaim.className = "live-menu-reclaim";
    reclaim.textContent = t("settings.liveMenuReclaim");
    reclaim.title = t("settings.liveMenuReclaimTitle");
    reclaim.setAttribute("aria-label", t("settings.liveMenuReclaimAria", { name: name.textContent }));
    if (opsIsOperatorKnown() === false) {
      reclaim.disabled = true;
      reclaim.title = t("settings.liveMenuReclaimNeedOperator");
      reclaim.setAttribute("aria-label", t("settings.liveMenuReclaimNeedOperator"));
    }
    reclaim.addEventListener("click", (event) => {
      event.stopPropagation();
      reclaimSessionSlot(row.id, reclaim);
    });
    item.append(open, reclaim);
    list.append(item);
  }
}

export async function toggleLiveMenu(anchor) {
  const menu = $("live-menu");
  if (anchoredMenu.anchor === anchor && !menu.hidden) {
    closeAnchoredMenu();
    return;
  }
  $("live-menu-count").textContent = "";
  $("live-menu-list").textContent = t("common.reading");
  openMenuAt(menu, anchor);
  await fillLiveMenu(anchor);
}

export async function refreshLiveSettings({ force = false } = {}) {
  if (!state.sessionId && !force) return null;
  if (!force && Date.now() - liveLimitAt < 5000) return null;
  liveLimitAt = Date.now();
  try {
    const view = await api(endpointPath("settings-get"));
    applyLiveLimit(view);
    return view;
  } catch {
    // 旧服务端没有这个路由：徽标保持隐藏，不影响聊天
    const slot = $("live-slot");
    if (slot) slot.hidden = true;
    return null;
  }
}

// ---------- 子代理徽标 / 面板（r7-subagent-panel V1+V2） ----------

/** 同一个会话的 `GET /v1/subagents` 最短间隔（多端同时刷新不去掉 RPC；与 live 徽标同口径）。 */
const SUBAGENT_POLL_MS = 5000;

/** 面板一次最多列多少条（服务端默认 20、上限 100；面板要能一眼看到一屏之上，取 50）。 */
const SUBAGENT_PANEL_LIMIT = 50;

/** 上次问 `/v1/subagents` 的时间（毫秒）：徽标不跟着每条事件抖。 */
let subagentAt = 0;

/** 把 `/v1/subagents`（V1 字段）落到会话栏徽标；`total` 为 0 / 旧服务端缺字段 ⇒ 隐藏。 */
function applyAgentBadge(view) {
  const slot = $("agent-slot");
  if (!slot) return;
  const text = subagentBadgeText(view);
  slot.hidden = !state.sessionId || !text;
  slot.textContent = text;
  if (!text) return;
  const total = Number(view.total);
  const active = Number(view.active) || 0;
  const states = view.states && typeof view.states === "object" ? view.states : {};
  const detail = Object.entries(states)
    .filter(([, n]) => Number(n) > 0)
    .map(([name, n]) => `${name} ${n}`)
    .join(" · ");
  slot.title = detail
    ? t("subagent.badgeTitleWithDetail", { total, active, detail })
    : t("subagent.badgeTitle", { total, active });
  slot.setAttribute("aria-label", t("subagent.badgeAria", { total, active }));
}

/** 切会话 / 退出登录时清徽标：旧会话的计数不能留在新会话头上。 */
export function clearAgentBadge() {
  // 徽标是「当前会话」的：会话一换人，上一个会话的子代理只读页也必须收掉
  // （同会话的刷新失败也会走到这里，`syncChildSession` 按父会话 id 比，不会误关）。
  syncChildSession(state.sessionId);
  const slot = $("agent-slot");
  if (!slot) return;
  slot.hidden = true;
  slot.textContent = "";
  slot.removeAttribute("title");
  slot.removeAttribute("aria-label");
}

/**
 * 徽标数据：`GET /v1/subagents?session=`（V1）。5 s 节流 + 旧服务端 404/缺字段静默降级
 * （结构照 `refreshLiveSettings`）。请求途中切了会话就丢弃回包。
 */
export async function refreshSubagents({ force = false } = {}) {
  const id = state.sessionId;
  if (!id) return null;
  if (!force && Date.now() - subagentAt < SUBAGENT_POLL_MS) return null;
  subagentAt = Date.now();
  try {
    const view = await api(`${endpointPath("subagents")}?session=${encodeURIComponent(id)}`);
    if (state.sessionId !== id) return null;
    applyAgentBadge(view);
    return view;
  } catch {
    // 旧服务端没有这条路由（404）/ 响应缺字段：徽标保持隐藏，不影响聊天
    if (state.sessionId === id) clearAgentBadge();
    return null;
  }
}

/** 面板里的提示行（无清单 / 无法枚举）：不用空面板。 */
function renderAgentPanelEmpty(text) {
  const list = $("agent-panel-list");
  list.textContent = "";
  const empty = document.createElement("div");
  empty.className = "live-menu-empty";
  empty.textContent = text;
  list.append(empty);
}

/**
 * 把 `/v1/subagents?agents=1` 画进 #agent-panel（行文案全部来自 model.js#subagentPanelView）。
 * r1：行可点——有 `childSessionId`（服务端解析到了子会话文件）才可点，点开只读子代理会话页；
 * `null` 保持不可点，用 title 说清「文件还没落盘」。
 * dispatch-r6 W2：同一条响应的 `caps[]` 一并递进层里（子代理页的 steer 入口按它开关；
 * 旧服务端没这个字段 ⇒ 空 ⇒ 入口保持 disabled）。
 */
function renderAgentPanel(data) {
  const view = subagentPanelView(data);
  // `agents[]` 的原始项带 `childSessionId`/`alive`（服务端只增字段，老服务端没有）：
  // 与 `view.rows` 严格一一对应（subagentPanelView 只做逐条映射，不筛不排），所以按下标取。
  const rawAgents = Array.isArray(data?.agents) ? data.agents : [];
  const caps = Array.isArray(data?.caps) ? data.caps : [];
  $("agent-panel-count").textContent =
    view.unavailable || view.empty ? "" : `（${view.rows.length}${view.truncated ? "+" : ""}）`;
  if (view.unavailable) {
    renderAgentPanelEmpty(t("subagent.panel.unavailable"));
    return;
  }
  if (view.empty) {
    renderAgentPanelEmpty(t("subagent.panel.empty"));
    return;
  }
  const list = $("agent-panel-list");
  list.textContent = "";
  view.rows.forEach((row, index) => {
    const raw = rawAgents[index] ?? null;
    const childSessionId = typeof raw?.childSessionId === "string" && raw.childSessionId ? raw.childSessionId : null;
    const item = document.createElement("div");
    item.className = "agent-row" + (childSessionId ? " clickable" : " unopenable");
    item.title = childSessionId
      ? t("subagent.panel.rowOpen", { label: row.label, id: childSessionId.slice(0, 8) })
      : t("subagent.row.unopenable", { run: row.runId || row.label });
    if (childSessionId) {
      // 面板是锚定菜单：先关菜单再开层，键盘 Enter/Space 与点击走同一条路。
      // dispatch-r4 W3：把本会话完整的 `agents[]` 一起递进去——层内列表栏要在同一层里
      // 直接切到别的子代理（不用先回父再点）。原始项只透传，不在这里另算一套。
      // dispatch-r6 W2：`caps` 也是同一条响应的字段，透传给层里的 steer 入口。
      const open = () => {
        closeAnchoredMenu();
        openChildSession(raw, rawAgents, caps);
      };
      item.tabIndex = 0;
      item.setAttribute("role", "button");
      item.addEventListener("click", open);
      item.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        open();
      });
    } else {
      item.setAttribute("aria-disabled", "true");
    }
    const top = document.createElement("div");
    top.className = "agent-row-top";
    const label = document.createElement("span");
    label.className = "agent-row-label";
    label.textContent = row.label;
    const state = document.createElement("span");
    // 状态值原样显示（running/queued/complete/failed…）：不翻译，免得与服务端对不上号
    state.className = "agent-row-state" + (row.state === SUBAGENT_FAILURE_STATE ? " failed" : "");
    state.textContent = row.state;
    top.append(label, state);
    const meta = document.createElement("div");
    meta.className = "agent-row-meta";
    meta.textContent = [row.agent, row.durationText, row.toolsText, row.turnsText].filter(Boolean).join(" · ");
    item.append(top, meta);
    // 失败原因只在 failed 时出现（model.js 已把其它状态的原因滤成空串）
    if (row.failure) {
      const failure = document.createElement("div");
      failure.className = "agent-row-failure";
      failure.textContent = t("subagent.failure", { reason: row.failure });
      item.append(failure);
    }
    list.append(item);
  });
}

/** 点徽标 = 展开/收起面板；每次打开现取（复用 openMenuAt(anchor) 定位，小屏自动 clamp 在视口内）。 */
export async function toggleAgentPanel(anchor) {
  const panel = $("agent-panel");
  if (anchoredMenu.anchor === anchor && !panel.hidden) {
    closeAnchoredMenu();
    return;
  }
  if (!state.sessionId) return;
  const id = state.sessionId;
  $("agent-panel-count").textContent = "";
  $("agent-panel-list").textContent = t("subagent.panel.reading");
  openMenuAt(panel, anchor);
  try {
    const data = await api(
      `${endpointPath("subagents")}?session=${encodeURIComponent(id)}&agents=1&limit=${SUBAGENT_PANEL_LIMIT}`,
    );
    // 请求途中菜单可能被关掉/改挂/切了会话：只在还挂在同一锚点上时落内容
    if (anchoredMenu.el === panel && anchoredMenu.anchor === anchor && state.sessionId === id) {
      renderAgentPanel(data);
      // 落点是在「读取中…」的尺寸上算的：内容真填进来后重量一次，避免长清单溢出视口
      openMenuAt(panel, anchor);
    }
  } catch (err) {
    if (anchoredMenu.el === panel) $("agent-panel-list").textContent = t("subagent.panel.loadFailed", { message: err.message });
  }
}

export function openSettings() {
  renderSettings();
  refreshLiveSettings({ force: true });
  probeOpsOperator().then(() => applyMaxLiveOperatorGate());
  $("settings").hidden = false;
}

export function closeSettings() {
  $("settings").hidden = true;
}

export async function checkUpdate() {
  try {
    const data = await api(endpointPath("update-check"));
    if (data?.error) {
      toast(t("settings.updateCheckFailed", { message: data.error }));
      return;
    }
    const parts = [t("settings.updateServerLine", { current: data.server.current, latest: data.server.latest ?? "?" })];
    if (data.android?.current) parts.push(t("settings.updateAndroidLine", { current: data.android.current, latest: data.android.latest ?? "?" }));
    toast(parts.join(" · "));
  } catch (err) {
    toast(t("settings.updateCheckFailed", { message: tError(err) }));
  }
}

// ---------- 自动更新提示 ----------
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * 自动检查更新（24 h 一次）：有新版才显示横幅，取数失败/旧服务端没这路由一律静默。
 * 手动入口在设置弹层里（`#settings` 的「检查更新」→ toast，dispatch-r9 R3），
 * 两条路读同一个 `/v1/update`（服务端 1 h 缓存）。
 */
/** 一组纯文本条目填进 <ul>（服务端/`CHANGELOG.md` 的内容一律走 textContent，不拼 HTML）。 */
function fillNotes(list, items) {
  list.textContent = "";
  for (const text of items ?? []) {
    const li = document.createElement("li");
    li.textContent = text;
    list.append(li);
  }
  list.hidden = (items?.length ?? 0) === 0;
}

export async function checkUpdateNotice() {
  try {
    if (!shouldAutoCheckUpdate(store(STORE_KEYS.updateCheckedAt), Date.now(), UPDATE_CHECK_INTERVAL_MS)) return;
    // 先落时间戳：离线/代理坏时不该每次刷新都再试一遍（失败也没有可操作的信息）。
    store(STORE_KEYS.updateCheckedAt, String(Date.now()));
    const data = await api(endpointPath("update-check"));
    const view = updateBannerView(data);
    if (!view) return;
    $("update-banner-text").textContent = view.text;
    if (data?.server?.url) $("update-banner-link").href = data.server.url;
    // 前 3 条 + 「展开改了什么」：条目全部来自 API 的 server.newer（不在这里写死 changelog）。
    fillNotes($("update-banner-notes"), view.items);
    fillNotes($("update-banner-all"), view.all);
    $("update-banner-all").hidden = true;
    $("update-banner-more").hidden = view.all.length <= view.items.length;
    $("update-banner-more").textContent = view.moreLabel;
    $("update-banner").hidden = false;
  } catch {
    // 离线、内网、旧服务端（404）：不打扰
  }
}

// ---------- 首次运行向导（新手友好） ----------

/**
 * 还没配对过任何设备时弹一次「从易到难怎么连」。地址全部来自 `/v1/reach`（服务端实测），
 * 不在前端猜 127.0.0.1 / 192.168.x.x —— 那正是新手填错的第一来源。
 */
export async function maybeShowFirstRun() {
  if (store(STORE_KEYS.firstRunSeen) === "1") return;
  try {
    const reach = await api(endpointPath("reach"));
    if (!reach?.firstRun) {
      // 已经配对过：不弹，也不再来问（服务端判定「firstRun」只对全新部署为真）
      store(STORE_KEYS.firstRunSeen, "1");
      return;
    }
    const guide = firstRunGuide(reach);
    $("first-run-title").textContent = guide.title;
    const list = $("first-run-lines");
    list.textContent = "";
    for (const line of guide.lines) {
      const li = document.createElement("li");
      // 文案里的 `code` 用反引号标出：切段插入，别 innerHTML（服务端地址来自网络）。
      const parts = String(line).split("`");
      parts.forEach((part, i) => {
        if (!part) return;
        if (i % 2 === 1) {
          const code = document.createElement("code");
          code.textContent = part;
          li.append(code);
        } else {
          li.append(document.createTextNode(part));
        }
      });
      list.append(li);
    }
    $("first-run-tutorial").href = guide.tutorialUrl;
    $("first-run").hidden = false;
  } catch {
    // 旧服务端没有 /v1/reach：安静降级到「看教程」（登录页本来就有链接）
  }
}

export function dismissFirstRun() {
  $("first-run").hidden = true;
  store(STORE_KEYS.firstRunSeen, "1");
}

export function bindPanels() {
  $("btn-ops-panel").addEventListener("click", () => openOpsPanel());
  $("btn-ops-refresh").addEventListener("click", () => loadOpsPanel());
  $("btn-ops-close").addEventListener("click", closeOpsPanel);
  $("btn-update").addEventListener("click", async () => {
    closeAnchoredMenu();
    store(STORE_KEYS.updateCheckedAt, String(Date.now()));
    await checkUpdate();
  });
  $("update-banner-close").addEventListener("click", () => {
    $("update-banner").hidden = true;
  });
  $("update-banner-more").addEventListener("click", () => {
    const full = $("update-banner-all");
    full.hidden = !full.hidden;
    $("update-banner-more").textContent = full.hidden ? t("panels.expandChanges") : t("panels.collapse");
  });
  $("first-run-close").addEventListener("click", dismissFirstRun);
  // 槽位徽标 = 活跃会话清单（哪几个活着），清单底部再给「调整上限」一个低频入口
  $("live-slot").addEventListener("click", () => toggleLiveMenu($("live-slot")));
  // 子代理徽标 = 本会话子代理面板（V2）：点开现取，不做后台轮询
  $("agent-slot").addEventListener("click", () => toggleAgentPanel($("agent-slot")));
  // 子代理只读页的「返回父会话」与 Esc 都收层（Esc 的监听由 subagent.js 开关时自己登记）
  $("subagent-view-back").addEventListener("click", closeChildSession);
  // WG（2026-12-13 用户报项）：折叠态（56px 图标栏）的全局设置入口。展开态的入口在抽屉 `#global-settings` 里，
  // 两颗走同一个 openSettings()，所以 ⋯ 菜单瘦身后折叠态也不丢「设置」。
  $("btn-rail-settings").addEventListener("click", () => openSettings());
  $("btn-live-settings").addEventListener("click", () => {
    closeAnchoredMenu();
    openSettings();
  });
  $("settings-maxlive-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const value = Number($("settings-maxlive-input").value);
    if (!Number.isInteger(value) || value < 0 || value > 1000000) {
      toast(t("settings.maxLiveInvalid"));
      return;
    }
    try {
      const view = await api(endpointPath("settings-set"), { method: "POST", body: { maxLive: value } });
      liveLimitAt = Date.now();
      applyLiveLimit(view);
      toast(t("settings.maxLiveSaved", { value: view.effective.value }));
    } catch (err) {
      const denied = err?.code === "operator_required";
      if (denied) {
        markOpsOperatorDenied();
        applyMaxLiveOperatorGate();
      }
      toast(denied ? t("error.operator_required") : t("settings.maxLiveSaveFailed", { message: tError(err) }));
    }
  });
  $("btn-settings").addEventListener("click", () => {
    closeAnchoredMenu();
    openSettings();
  });
  $("settings-close").addEventListener("click", closeSettings);
  $("settings").addEventListener("click", (event) => {
    if (event.target === $("settings")) closeSettings();
  });
  $("btn-clear-cache").addEventListener("click", () => {
    const removed = clearHistoryCaches();
    renderSettings();
    toast(removed ? t("settings.cacheCleared", { count: removed }) : t("settings.cacheNothing"));
  });
  $("settings-origin-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const target = normalizeOrigin($("settings-origin-input").value);
    if (!target) {
      toast(t("settings.originInvalid"));
      return;
    }
    if (target === location.origin) {
      toast(t("settings.originSame"));
      return;
    }
    location.href = `${target}/`;
  });
}
