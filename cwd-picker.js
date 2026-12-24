// 工作区路径联想与文件夹选择器：
//   - `#new-cwd` 输入时按文件系统列一级目录做前缀补全（`GET /v1/workspace?path=<dir>&list=1`），
//     同时把已有工作区（会话/工作区列表里的 cwd）混在候选里；
//   - 「选择文件夹」按钮打开 `#cwd-picker-modal`，逐级浏览目录并一键回填当前目录。
// 服务端 `/v1/workspace?list=1` 只列一层、`entries` 带 `isDir`；列举失败/超时静默退化成只有已有工作区候选，
// 不把联想区打成报错（断言口径与安卓 mobile-r6 同源）。

import { $, state } from "./state.js";
import { api } from "./net.js";
import { endpointPath } from "./protocol-path.js";
import { t } from "./i18n.js";
import { cwdSuggestionLabel, mergeCwdSuggestions, normalizeWorkspacePath } from "./workspaces.js";

const KNOWN_LIMIT = 8;
const SUGGEST_LIMIT = 40;
const DEBOUNCE_MS = 120;
const PICKER_WALK_UP_MAX = 8;

let homeDir = null;
let homeInflight = null;
let sugSeq = 0;
let sugTimer = null;
let skipFocusSuggest = false;
let suggestions = [];
let activeIndex = -1;
let listSeq = 0;
let pickerCurrent = "";
let pickerHome = null;
/** 复用入口的回调（非空时「选择此文件夹」交给调用方，不写回 `#new-cwd`）。 */
let pickerOnPick = null;
/** 复用模式：打开前的焦点源（取消/Esc/选完还焦点，不在已隐藏的 modal 里丢焦）。 */
let pickerOpener = null;

function joinDir(dir, name) {
  if (!dir) return name;
  return dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
}

function parentDir(dir) {
  if (!dir || dir === "/") return "/";
  const trimmed = dir.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  if (idx <= 0) return "/";
  return trimmed.slice(0, idx);
}

/**
 * 把输入框文本拆成「要列哪一级目录」+「当前正在补全的前缀」。
 * `/home/x/p` → dir=`/home/x/`, prefix=`p`；`/home/x/` → dir=`/home/x/`, prefix=``；
 * 相对路径 `p` → dir=home + "/", prefix=`p`。
 */
function splitInput(raw, home) {
  const value = String(raw ?? "");
  if (!value) return { dir: "", prefix: "" };
  if (value.endsWith("/")) return { dir: value, prefix: "" };
  const idx = value.lastIndexOf("/");
  if (idx < 0) return { dir: home ? (home.endsWith("/") ? home : `${home}/`) : "", prefix: value };
  return { dir: idx === 0 ? "/" : value.slice(0, idx + 1), prefix: value.slice(idx + 1) };
}

async function ensureHome() {
  if (homeDir) return homeDir;
  if (homeInflight) return homeInflight;
  homeInflight = api(`${endpointPath("workspace")}?path=${encodeURIComponent("/")}&list=1`)
    .then((res) => {
      homeDir = res?.home || res?.path || "/";
      return homeDir;
    })
    .catch(() => "/")
    .finally(() => {
      homeInflight = null;
    });
  return homeInflight;
}

/** 归一化路径用于“自身候选”比较：去首尾空白与尾斜杠（保留根 `/`）。 */
export function stripTrailingSlash(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw === "/") return raw;
  return raw.replace(/\/+$/, "");
}

/** 候选是否就是当前输入本身（选中/输入完整目录后不该再弹同值气泡；web-group-ux-r1）。 */
export function isSelfSuggestion(value, input) {
  const a = stripTrailingSlash(value);
  return Boolean(a) && a === stripTrailingSlash(input);
}

/** 已有工作区：会话行 cwd + /v1/workspaces 的 path（去重、保持出现顺序）。 */
function knownWorkspaces() {
  const seen = new Set();
  const out = [];
  const push = (p) => {
    const value = String(p ?? "").trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  for (const w of state.workspaces ?? []) push(w?.path);
  for (const s of state.sessions ?? []) push(s?.cwd);
  return out;
}

function hideSuggestions() {
  const box = $("cwd-suggestions");
  if (box) {
    box.hidden = true;
    box.textContent = "";
  }
  $("new-cwd")?.setAttribute("aria-expanded", "false");
  suggestions = [];
  activeIndex = -1;
}

function renderSuggestions() {
  const box = $("cwd-suggestions");
  if (!box) return;
  box.textContent = "";
  if (!suggestions.length) {
    box.hidden = true;
    $("new-cwd")?.setAttribute("aria-expanded", "false");
    activeIndex = -1;
    return;
  }
  $("new-cwd")?.setAttribute("aria-expanded", "true");
  if (activeIndex >= suggestions.length) activeIndex = suggestions.length - 1;
  suggestions.forEach((item, index) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cwd-suggestion" + (index === activeIndex ? " active" : "");
    btn.dataset.index = String(index);
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", index === activeIndex ? "true" : "false");
    const label = document.createElement("span");
    label.className = "cwd-suggestion-path";
    label.textContent = item.label || (item.kind === "dir" ? item.name : item.value);
    btn.append(label);
    if (item.kind === "known") {
      const tag = document.createElement("span");
      tag.className = "cwd-suggestion-tag";
      tag.textContent = t("cwdPicker.knownTag");
      btn.append(tag);
    }
    box.append(btn);
  });
  box.hidden = false;
}

export async function loadCwdSuggestions() {
  const input = $("new-cwd");
  if (!input) return;
  const raw = input.value;
  const seq = ++sugSeq;
  const home = await ensureHome();
  if (seq !== sugSeq) return;
  const { dir, prefix } = splitInput(raw, home);
  const trimmed = raw.trim();
  const known = knownWorkspaces();
  const knownSet = new Set(known.map((p) => normalizeWorkspacePath(p)));

  // 文件系统一级目录（前缀补全）：先取回以拿服务端归一化目录，再用它做相对展示基准。
  let payload = null;
  if (dir) {
    try {
      payload = await api(`${endpointPath("workspace")}?path=${encodeURIComponent(dir)}&list=1`);
    } catch {
      payload = null;
    }
    if (seq !== sugSeq) return;
  }
  const baseDir = payload?.path || dir;

  // 1) 已有工作区（空输入时给出最近工作区列表，方便直接选回上次项目）
  const matchPrefix = trimmed ? (trimmed.startsWith("/") ? trimmed : joinDir(home, trimmed)) : "";
  const knownItems = [];
  let knownCount = 0;
  for (const p of known) {
    if (knownCount >= KNOWN_LIMIT) break;
    if (isSelfSuggestion(p, trimmed)) continue;
    if (matchPrefix && !p.startsWith(matchPrefix)) continue;
    const value = stripTrailingSlash(p);
    const label = cwdSuggestionLabel(value, baseDir) || value;
    knownItems.push({ kind: "known", value, name: label, label });
    knownCount += 1;
  }

  // 2) 文件系统一级目录：与已有工作区按归一化路径去重归并（known 优先，保留「已有工作区」tag）。
  const dirItems = [];
  if (payload) {
    const showHidden = prefix.startsWith(".");
    const resolvedDir = payload.path || dir;
    const dirHits = [];
    for (const entry of Array.isArray(payload.entries) ? payload.entries : []) {
      if (!entry?.isDir) continue;
      const name = String(entry.name ?? "");
      if (!name || name === "." || name === "..") continue;
      if (name.startsWith(".") && !showHidden) continue;
      if (prefix && !name.startsWith(prefix)) continue;
      const value = joinDir(resolvedDir, name);
      if (isSelfSuggestion(value, trimmed)) continue;
      const kind = knownSet.has(normalizeWorkspacePath(value)) ? "known" : "dir";
      dirHits.push({ kind, name, value, label: cwdSuggestionLabel(value, baseDir) || name });
    }
    dirHits.sort((a, b) => a.name.localeCompare(b.name));
    dirItems.push(...dirHits.slice(0, SUGGEST_LIMIT));
  }

  if (seq !== sugSeq) return;
  suggestions = mergeCwdSuggestions(knownItems, dirItems);
  activeIndex = -1;
  renderSuggestions();
}

function applySuggestion(index) {
  const item = suggestions[index];
  if (!item) return;
  const input = $("new-cwd");
  input.value = item.value;
  hideSuggestions();
  if (document.activeElement !== input) skipFocusSuggest = true;
  input.focus();
}

function scheduleSuggestions() {
  if (sugTimer) clearTimeout(sugTimer);
  sugTimer = setTimeout(() => {
    sugTimer = null;
    loadCwdSuggestions().catch(() => {});
  }, DEBOUNCE_MS);
}

function setPickerError(message) {
  const el = $("cwd-picker-error");
  if (!el) return;
  el.textContent = message || "";
  el.hidden = !message;
}

/** 列出 picker 当前目录；失败时显示错误并保留原目录（返回 false）。 */
async function showPickerDir(dir) {
  const seq = ++listSeq;
  setPickerError("");
  const target = dir || "/";
  let payload = null;
  try {
    payload = await api(`${endpointPath("workspace")}?path=${encodeURIComponent(target)}&list=1`);
  } catch (err) {
    if (seq !== listSeq) return false;
    setPickerError(t("cwdPicker.loadFailed", { message: err?.message ?? String(err) }));
    return false;
  }
  if (seq !== listSeq) return false;
  if (!payload?.exists || !payload?.isDir) {
    setPickerError(t("cwdPicker.loadFailed", { message: target }));
    return false;
  }
  if (payload.home) {
    pickerHome = payload.home;
    if (!homeDir) homeDir = payload.home;
  }
  pickerCurrent = payload.path || target;
  $("cwd-picker-path").textContent = pickerCurrent;
  const list = $("cwd-picker-list");
  list.textContent = "";
  const dirs = (Array.isArray(payload.entries) ? payload.entries : [])
    .filter((entry) => entry?.isDir && entry.name && !String(entry.name).startsWith("."))
    .map((entry) => ({ name: String(entry.name), isDir: true }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!dirs.length) {
    const empty = document.createElement("div");
    empty.className = "cwd-picker-empty";
    empty.textContent = t("cwdPicker.empty");
    list.append(empty);
  } else {
    for (const item of dirs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cwd-picker-item";
      btn.dataset.name = item.name;
      const icon = document.createElement("span");
      icon.className = "cwd-picker-icon";
      icon.textContent = "▸";
      icon.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "cwd-picker-name";
      label.textContent = item.name;
      btn.append(icon, label);
      list.append(btn);
    }
  }
  return true;
}

/**
 * 打开共享文件夹选择器（`#cwd-picker-modal`）：
 *   - `initialPath`：从该目录（存在则用，否则逐级上溯）或 home 起步；
 *   - `onPick`：非空时「选择此文件夹」把选中的目录交给调用方（不写回 `#new-cwd`），
 *     新建工作区/新建会话不传 onPick，保持写回 `#new-cwd` 的原行为。
 */
export async function openCwdPickerFor({ initialPath = "", onPick = null, opener = null } = {}) {
  const modal = $("cwd-picker-modal");
  if (!modal) return false;
  pickerOnPick = typeof onPick === "function" ? onPick : null;
  pickerOpener = opener ?? (typeof document !== "undefined" ? document.activeElement ?? null : null);
  modal.hidden = false;
  const home = await ensureHome();
  if (!pickerHome) pickerHome = home;
  setPickerError("");
  $("cwd-picker-path").textContent = "";
  $("cwd-picker-list").textContent = "";
  const raw = String(initialPath ?? "").trim();
  let candidate = raw ? (raw.startsWith("/") ? raw : joinDir(home, raw)) : home;
  if (!candidate.endsWith("/") && candidate !== "/") {
    // 起点可能指向一个已存在目录（直接用它），也可能只是前缀或文件：先试它本身
    candidate = candidate.replace(/\/+$/, "");
  }
  let tried = 0;
  let ok = false;
  let next = candidate;
  while (tried < PICKER_WALK_UP_MAX) {
    ok = await showPickerDir(next);
    if (ok) break;
    const up = parentDir(next);
    if (up === next) break;
    next = up;
    tried += 1;
  }
  if (!ok) {
    ok = await showPickerDir(home);
  }
  const cancelBtn = $("cwd-picker-cancel");
  if (cancelBtn) cancelBtn.focus();
  return ok;
}

function closeCwdPicker() {
  const modal = $("cwd-picker-modal");
  const reuse = pickerOnPick !== null;
  const opener = pickerOpener;
  pickerOnPick = null;
  pickerOpener = null;
  if (!modal) return;
  modal.hidden = true;
  listSeq += 1;
  if (reuse && opener && opener.isConnected !== false && typeof opener.focus === "function") opener.focus();
}

function pickCurrentDir() {
  if (!pickerCurrent) return;
  const onPick = pickerOnPick;
  const picked = pickerCurrent;
  closeCwdPicker();
  if (typeof onPick === "function") {
    onPick(picked);
    return;
  }
  const input = $("new-cwd");
  if (!input) return;
  input.value = picked;
  hideSuggestions();
  if (document.activeElement !== input) skipFocusSuggest = true;
  input.focus();
}

/** 取消/关闭时把焦点还给 `#new-cwd`（仅默认模式；复用入口交还给调用方页面）。 */
function restoreDefaultPickerFocus() {
  const input = $("new-cwd");
  if (input) input.focus();
}

export function bindCwdPicker() {
  const input = $("new-cwd");
  const box = $("cwd-suggestions");
  const modal = $("cwd-picker-modal");
  if (input) {
    input.addEventListener("input", () => {
      activeIndex = -1;
      scheduleSuggestions();
    });
    input.addEventListener("focus", () => {
      // 选择器/点候选刚写回值时不要立刻再弹候选（尤其同值自身气泡）
      if (skipFocusSuggest) {
        skipFocusSuggest = false;
        return;
      }
      if (input.value.trim()) scheduleSuggestions();
    });
    input.addEventListener("blur", () => {
      setTimeout(() => {
        if (box && !box.contains(document.activeElement)) hideSuggestions();
      }, 120);
    });
    input.addEventListener("keydown", (event) => {
      if (!box || box.hidden) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (!suggestions.length) return;
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        activeIndex = (activeIndex + delta + suggestions.length) % suggestions.length;
        renderSuggestions();
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && activeIndex >= 0) {
        event.preventDefault();
        applySuggestion(activeIndex);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        hideSuggestions();
      }
    });
  }
  if (box) {
    // 防止 mousedown 把焦点从输入框抢走导致候选列表先被 blur 隐藏
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", (event) => {
      const btn = event.target instanceof Element ? event.target.closest(".cwd-suggestion") : null;
      if (!btn) return;
      applySuggestion(Number(btn.dataset.index));
    });
  }
  document.addEventListener("pointerdown", (event) => {
    if (!box || box.hidden) return;
    const target = event.target;
    if (target === input || (target instanceof Node && box.contains(target))) return;
    hideSuggestions();
  });
  const browse = $("btn-cwd-browse");
  if (browse) {
    browse.addEventListener("click", () => {
      openCwdPickerFor({ initialPath: input?.value ?? "" }).catch(() => {});
    });
  }
  if (modal) {
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeCwdPicker();
    });
    modal.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      const reuse = pickerOnPick !== null;
      closeCwdPicker();
      if (!reuse) restoreDefaultPickerFocus();
    });
    const list = $("cwd-picker-list");
    if (list) {
      list.addEventListener("click", (event) => {
        const btn = event.target instanceof Element ? event.target.closest(".cwd-picker-item") : null;
        if (!btn || !btn.dataset.name) return;
        showPickerDir(joinDir(pickerCurrent, btn.dataset.name)).catch(() => {});
      });
    }
    const up = $("cwd-picker-up");
    if (up) up.addEventListener("click", () => showPickerDir(parentDir(pickerCurrent)).catch(() => {}));
    const home = $("cwd-picker-home");
    if (home) home.addEventListener("click", () => showPickerDir(pickerHome || homeDir || "/").catch(() => {}));
    const cancel = $("cwd-picker-cancel");
    if (cancel) {
      cancel.addEventListener("click", () => {
        const reuse = pickerOnPick !== null;
        closeCwdPicker();
        if (!reuse) restoreDefaultPickerFocus();
      });
    }
    const select = $("cwd-picker-select");
    if (select) select.addEventListener("click", pickCurrentDir);
  }
}

