// 开机名单 / 开机指令面板（boot-GUI hub 侧 R3，user-todo-20261222；R4 结构化重做）。
// 入口：设置弹层「开机名单」（编辑 boot-list.txt / boot-aliases.tsv，试算只调 plugin 校验）；
// 会话 ⋯ 菜单 / 工作区组头 ⋮ 菜单「开机指令」（编辑 <cwd>/.pi/boot/INBOX.md，展示 mtime/状态/只读 pointers）。
// R4 结构化（对齐 Android RestartConsoleDialog 的「勾选 + 纯文字输入」范式）：
//   - 开机名单：@at 时间 = 文本框（留空 = 下一个本地 09:00）；项目 = 勾选（选项来自别名表，勾选顺序即名单顺序）；
//     未登记目录走文件夹选择器（`GET /v1/workspace?path=&list=1`）登记成别名后再勾选；
//   - 别名表：别名名 = 文本框；路径 = 只读展示 + 文件夹选择器写回（不提供手写路径输入框）；
//   - 原文件注释行 / 无法结构化的原行原样保留写回（不丢用户原注释）。
// 约束：所有文本写入走 textContent/value（不拼 innerHTML）；调端点一律 endpointPath(契约 id)；
// 校验/试算结果只如实展示服务端返回的 validation（available:false 不伪造 ok，errors/warnings 带行号）。

import { $, state } from "./state.js";
import { api, toast } from "./net.js";
import { endpointPath } from "./protocol-path.js";
import { normalizeWorkspacePath } from "./workspaces.js";
import { t, tError, onLocaleChange } from "./i18n.js";

let inboxCwd = null;
let listLoaded = false;
let inboxLoaded = false;

/** 名单结构化模型：comments 原注释行、at = `@at` 时间、preserved 原样写回行、groups 名单行（每行一组单元键）。 */
let listModel = { at: "", comments: [], preserved: [], groups: [] };
/** 别名表结构化模型：rows = { id, alias, path }（id 稳定，勾选键用它，改名不丢勾选）。 */
let aliasModel = { comments: [], preserved: [], rows: [] };
let rowSeq = 0;
const aliasNameEls = new Map();
/** 文件夹选择器状态（逐级浏览 `GET /v1/workspace?path=&list=1`，点选后写回别名行路径）。 */
let picker = { open: false, targetRowId: null, currentDir: "", loadedDir: "", entries: [], homeDir: "", workspaces: [], error: "", seq: 0 };

const AT_PREFIX = "@at";
const TIME_TOKEN_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const ALIAS_KEY_PREFIX = "alias:";
const RAW_KEY_PREFIX = "raw:";

function clearBox(el) {
  if (el) el.textContent = "";
}

function mk(tag, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function line(container, text, className = "") {
  if (!container) return null;
  const div = mk("div", className, text);
  container.append(div);
  return div;
}

function baseName(file) {
  if (typeof file !== "string" || !file) return "";
  const parts = file.split("/");
  return parts[parts.length - 1] || file;
}

// ---------- 结构化模型：解析 / 生成（纯函数，测试可直接断言） ----------

/**
 * 解析 boot-list.txt：`#` 注释保留；`@at <时间>` 唯一则落 at（重复/坏形状进 preserved）；
 * 行首时间的行与无法结构化的行原样进 preserved；其余行按空白拆成单元键（别名行 → `alias:<id>`，否则 `raw:<name>`）。
 */
export function parseListContent(text, aliasRows = []) {
  const byAlias = new Map();
  for (const row of Array.isArray(aliasRows) ? aliasRows : []) {
    const name = String(row?.alias ?? "").trim();
    if (name && !byAlias.has(name)) byAlias.set(name, row.id);
  }
  const keyFor = (name) => (byAlias.has(name) ? `${ALIAS_KEY_PREFIX}${byAlias.get(name)}` : `${RAW_KEY_PREFIX}${name}`);
  const model = { at: "", comments: [], preserved: [], groups: [] };
  for (const rawLine of String(text ?? "").split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) { model.comments.push(trimmed); continue; }
    const tokens = trimmed.split(/\s+/);
    if (tokens[0] === AT_PREFIX) {
      if (tokens.length === 2 && !model.at) { model.at = tokens[1]; continue; }
      model.preserved.push(trimmed);
      continue;
    }
    if (TIME_TOKEN_RE.test(tokens[0])) { model.preserved.push(trimmed); continue; }
    model.groups.push(tokens.map(keyFor));
  }
  return model;
}

/** 结构化模型 → boot-list.txt 文本（注释 → @at → 保留行 → 名单行，一组一行、空白分隔）。 */
export function serializeListContent(model, aliasRows = []) {
  const rowsById = new Map((Array.isArray(aliasRows) ? aliasRows : []).map((row) => [row.id, row]));
  const nameFor = (key) => {
    const text = String(key ?? "");
    if (text.startsWith(ALIAS_KEY_PREFIX)) return String(rowsById.get(Number(text.slice(ALIAS_KEY_PREFIX.length)))?.alias ?? "").trim();
    return text.startsWith(RAW_KEY_PREFIX) ? text.slice(RAW_KEY_PREFIX.length) : text;
  };
  const lines = [...(model.comments ?? [])];
  if (model.at) lines.push(`${AT_PREFIX} ${model.at}`);
  for (const preserved of model.preserved ?? []) lines.push(preserved);
  for (const group of model.groups ?? []) {
    const names = group.map(nameFor).filter(Boolean);
    if (names.length) lines.push(names.join(" "));
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/** 解析 boot-aliases.tsv：注释保留；两段行 → alias 行；其余原样进 preserved（校验器仍按原行报行号）。 */
export function parseAliasContent(text) {
  const model = { comments: [], preserved: [], rows: [] };
  for (const rawLine of String(text ?? "").split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) { model.comments.push(trimmed); continue; }
    const parts = trimmed.split(/\s+/);
    if (parts.length === 2) { rowSeq += 1; model.rows.push({ id: rowSeq, alias: parts[0], path: parts[1] }); continue; }
    model.preserved.push(trimmed);
  }
  return model;
}

/** 别名表模型 → boot-aliases.tsv 文本（每行 `<别名>\t<绝对路径>`；半行按原文写回，让校验器如实报错）。 */
export function serializeAliasContent(model) {
  const lines = [...(model.comments ?? [])];
  for (const row of model.rows ?? []) {
    const alias = String(row.alias ?? "").trim();
    const path = String(row.path ?? "").trim();
    if (!alias && !path) continue;
    lines.push(alias && path ? `${alias}\t${path}` : alias || path);
  }
  for (const preserved of model.preserved ?? []) lines.push(preserved);
  return lines.length ? `${lines.join("\n")}\n` : "";
}

// ---------- 勾选单元（别名表 + 原名单里的未登记别名） ----------

function selectedKeys() {
  return listModel.groups.flat();
}

function isUnitSelected(key) {
  return listModel.groups.some((group) => group.includes(key));
}

/** 可勾选单元：别名行的别名（非空）+ 原名单里未登记的 raw 键；勾选中的排在前面（可见顺序 = 名单顺序）。 */
function orderedUnits() {
  const units = [];
  const byKey = new Map();
  for (const row of aliasModel.rows) {
    const label = String(row.alias ?? "").trim();
    if (!label) continue;
    const key = `${ALIAS_KEY_PREFIX}${row.id}`;
    const entry = { key, label, path: String(row.path ?? "").trim(), unknown: false, checked: false };
    units.push(entry);
    byKey.set(key, entry);
  }
  for (const key of selectedKeys()) {
    if (byKey.has(key)) continue;
    const label = key.startsWith(RAW_KEY_PREFIX) ? key.slice(RAW_KEY_PREFIX.length) : key;
    const entry = { key, label, path: "", unknown: true, checked: false };
    units.push(entry);
    byKey.set(key, entry);
  }
  const ordered = [];
  for (const key of selectedKeys()) {
    const entry = byKey.get(key);
    if (!entry) continue;
    entry.checked = true;
    ordered.push(entry);
    byKey.delete(key);
  }
  for (const entry of units) if (byKey.has(entry.key)) ordered.push(entry);
  return ordered;
}

function toggleUnit(key) {
  if (typeof key !== "string" || !key) return;
  if (isUnitSelected(key)) {
    listModel.groups = listModel.groups.map((group) => group.filter((item) => item !== key)).filter((group) => group.length > 0);
    return;
  }
  if (listModel.groups.length > 0) listModel.groups[listModel.groups.length - 1].push(key);
  else listModel.groups = [[key]];
}

// ---------- 渲染：勾选区 / 别名行 / 保留行 ----------

function renderUnits() {
  const box = $("boot-list-units");
  if (!box) return;
  clearBox(box);
  const units = orderedUnits();
  if (!units.length) return line(box, t("bootList.unitsEmpty"), "hint small");
  for (const unit of units) {
    const row = mk("div", "boot-unit-row");
    const check = mk("input", "boot-unit-check");
    check.type = "checkbox";
    check.checked = unit.checked === true;
    check.dataset.bootAct = "toggle-unit";
    check.dataset.unit = unit.key;
    check.setAttribute("aria-label", unit.label || t("bootList.unitUnknown"));
    row.append(check, mk("span", "boot-unit-name", unit.label));
    if (unit.path) {
      const pathEl = mk("span", "boot-unit-path", unit.path);
      pathEl.title = unit.path;
      row.append(pathEl);
    } else if (unit.unknown) row.append(mk("span", "boot-unit-unknown", t("bootList.unitUnknown")));
    box.append(row);
  }
}

function renderActionButton(containerId, act, textKey) {
  const box = $(containerId);
  if (!box) return;
  clearBox(box);
  const btn = mk("button", "btn", t(textKey));
  btn.type = "button";
  btn.dataset.bootAct = act;
  box.append(btn);
}

function renderPreservedLines(containerId, labelKey, rows) {
  const box = $(containerId);
  if (!box) return;
  clearBox(box);
  box.hidden = rows.length === 0;
  if (!rows.length) return;
  line(box, t(labelKey), "hint small");
  for (const text of rows) box.append(mk("div", "boot-preserved-line", text));
}

function renderAliasRows() {
  const box = $("boot-aliases-rows");
  if (!box) return;
  clearBox(box);
  aliasNameEls.clear();
  if (!aliasModel.rows.length) return line(box, t("bootList.aliasesEmpty"), "hint small");
  for (const row of aliasModel.rows) {
    const rowEl = mk("div", "boot-alias-row");
    rowEl.dataset.row = String(row.id);

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "boot-input boot-alias-name";
    nameInput.spellcheck = false;
    nameInput.autocomplete = "off";
    nameInput.value = String(row.alias ?? "");
    nameInput.dataset.bootAct = "alias-name";
    nameInput.dataset.row = String(row.id);
    nameInput.setAttribute("aria-label", t("bootList.aliasNameAria"));
    nameInput.placeholder = t("bootList.aliasNamePlaceholder");
    aliasNameEls.set(row.id, nameInput);

    const pathText = String(row.path ?? "");
    const pathEl = mk("span", "boot-alias-path", pathText || t("bootList.aliasPathEmpty"));
    pathEl.dataset.bootAct = "alias-pick";
    pathEl.dataset.row = String(row.id);
    pathEl.title = pathText;

    const rowButton = (act, labelKey) => {
      const btn = mk("button", "btn", t(labelKey));
      btn.type = "button";
      btn.dataset.bootAct = act;
      btn.dataset.row = String(row.id);
      return btn;
    };
    rowEl.append(nameInput, pathEl, rowButton("alias-pick", "bootList.aliasPick"), rowButton("alias-remove", "bootList.aliasRemove"));
    box.append(rowEl);
  }
}

/** 整块按模型重画（加载/保存/语言切换都走这里；动态标签用 t() 直写）。 */
function renderBootStructure() {
  const atInput = $("boot-list-at");
  if (atInput) atInput.value = String(listModel.at ?? "");
  renderUnits();
  renderActionButton("boot-list-actions", "add-from-folder", "bootList.addFromFolder");
  renderPreservedLines("boot-list-preserved", "bootList.preservedLabel", listModel.preserved ?? []);
  renderAliasRows();
  renderActionButton("boot-alias-actions", "add-alias", "bootList.aliasAdd");
  renderPreservedLines("boot-aliases-notes", "bootList.aliasNotesLabel", aliasModel.preserved ?? []);
}

// ---------- 文件夹选择器（逐级浏览 /v1/workspace?path=&list=1；点选写回别名行） ----------

function joinDir(dir, name) {
  if (!dir) return name;
  return dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
}

function parentDir(dir) {
  if (!dir || dir === "/") return "/";
  const trimmed = dir.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx <= 0 ? "/" : trimmed.slice(0, idx);
}

function pickerButton(act, label, extra = {}) {
  const btn = mk("button", "btn", label);
  btn.type = "button";
  btn.dataset.bootAct = act;
  for (const [key, value] of Object.entries(extra)) btn.dataset[key] = value;
  return btn;
}

function renderPicker() {
  const root = $("boot-dir-picker");
  if (!root) return;
  clearBox(root);
  root.append(mk("h3", "boot-dir-title", t("bootList.pickTitle")));
  const pathLine = mk("div", "boot-dir-path", picker.currentDir || t("bootList.pickLoading"));
  pathLine.title = picker.currentDir;
  root.append(pathLine);
  const toolbar = mk("div", "boot-dir-toolbar");
  toolbar.append(
    pickerButton("picker-up", t("bootList.pickUp")), pickerButton("picker-home", t("bootList.pickHome")),
    pickerButton("picker-pick", t("bootList.pickCurrent")), pickerButton("picker-cancel", t("bootList.pickCancel")),
  );
  root.append(toolbar);
  if (picker.error) line(root, picker.error, "error small");

  const list = mk("div", "boot-dir-list");
  const dirs = (Array.isArray(picker.entries) ? picker.entries : [])
    .filter((entry) => entry?.isDir && entry.name && !String(entry.name).startsWith("."))
    .map((entry) => String(entry.name)).sort((a, b) => a.localeCompare(b));
  if (!dirs.length) line(list, t("bootList.pickEmpty"), "hint small");
  for (const name of dirs) {
    const full = joinDir(picker.currentDir, name);
    const row = mk("div", "boot-dir-row");
    const enter = mk("button", "boot-dir-name", name);
    enter.type = "button";
    enter.dataset.bootAct = "picker-enter";
    enter.dataset.name = name;
    row.append(enter, pickerButton("picker-pick", t("bootList.pickSelect"), { path: full }));
    list.append(row);
  }
  root.append(list);

  if (picker.workspaces.length) {
    root.append(mk("div", "boot-dir-workspaces-label", t("bootList.pickWorkspaces")));
    const shortcuts = mk("div", "boot-dir-workspaces");
    for (const path of picker.workspaces) {
      const row = mk("div", "boot-dir-row");
      const label = mk("span", "boot-dir-workspace-path", path);
      label.title = path;
      row.append(label, pickerButton("picker-pick", t("bootList.pickSelect"), { path }));
      shortcuts.append(row);
    }
    root.append(shortcuts);
  }
}

async function loadPickerWorkspaces() {
  if (picker.workspaces.length) return;
  let payload = null;
  try {
    payload = await api(`${endpointPath("workspaces")}?limit=200`);
  } catch {
    payload = null;
  }
  const rows = Array.isArray(payload?.workspaces) ? payload.workspaces : [];
  picker.workspaces = rows.map((row) => String(row?.path ?? "")).filter(Boolean).slice(0, 50);
  if (picker.open) renderPicker();
}

async function loadDir(dir) {
  const target = normalizeWorkspacePath(dir || "") || "/";
  const seq = ++picker.seq;
  picker.error = "";
  renderPicker();
  let payload = null;
  try {
    payload = await api(`${endpointPath("workspace")}?path=${encodeURIComponent(target)}&list=1`);
  } catch (err) {
    if (seq !== picker.seq) return false;
    picker.error = t("bootList.pickLoadFailed", { message: tError(err) });
    renderPicker();
    return false;
  }
  if (seq !== picker.seq) return false;
  if (!payload?.exists || !payload?.isDir) {
    picker.error = t("bootList.pickLoadFailed", { message: target });
    renderPicker();
    return false;
  }
  if (payload.home) picker.homeDir = String(payload.home);
  picker.currentDir = normalizeWorkspacePath(payload.path || target);
  picker.loadedDir = picker.currentDir;
  picker.entries = Array.isArray(payload.entries) ? payload.entries : [];
  renderPicker();
  return true;
}

function openDirPicker(rowId) {
  const root = $("boot-dir-picker");
  if (!root) return;
  Object.assign(picker, { open: true, targetRowId: rowId, error: "", currentDir: "", loadedDir: "", entries: [], seq: picker.seq + 1 });
  root.hidden = false;
  renderPicker();
  loadPickerWorkspaces().catch(() => {});
  const row = aliasModel.rows.find((item) => item.id === rowId);
  loadDir(normalizeWorkspacePath(row?.path ?? "") || picker.homeDir || "/").catch(() => {});
}

function closeDirPicker() {
  Object.assign(picker, { open: false, seq: picker.seq + 1, targetRowId: null, currentDir: "", loadedDir: "", entries: [], error: "" });
  const root = $("boot-dir-picker");
  if (!root) return;
  clearBox(root);
  root.hidden = true;
}

/** 点选文件夹 → 写回别名行路径（不把路径塞进任何文本输入框），收起选择器并重画。 */
function pickDir(rawPath) {
  const path = normalizeWorkspacePath(rawPath || "");
  if (!path) return;
  const row = aliasModel.rows.find((item) => item.id === picker.targetRowId);
  closeDirPicker();
  if (!row) return;
  row.path = path;
  renderAliasRows();
  renderUnits();
}

function addAliasRow(options = {}) {
  rowSeq += 1;
  const row = { id: rowSeq, alias: "", path: "" };
  aliasModel.rows.push(row);
  renderAliasRows();
  renderUnits();
  if (options.openPicker === true) openDirPicker(row.id);
}

function removeAliasRow(rowId) {
  const index = aliasModel.rows.findIndex((item) => item.id === rowId);
  if (index < 0) return;
  aliasModel.rows.splice(index, 1);
  const key = `${ALIAS_KEY_PREFIX}${rowId}`;
  listModel.groups = listModel.groups.map((group) => group.filter((item) => item !== key)).filter((group) => group.length > 0);
  if (picker.open && picker.targetRowId === rowId) closeDirPicker();
  renderAliasRows();
  renderUnits();
}

// ---------- 面板事件（单一委托：动态按钮不进 index.html 静态入口计数） ----------

const bootClickActs = {
  "toggle-unit": (target) => {
    toggleUnit(target.dataset.unit ?? "");
    renderUnits();
  },
  "add-alias": () => addAliasRow(),
  "add-from-folder": () => addAliasRow({ openPicker: true }),
  "alias-pick": (target) => openDirPicker(Number(target.dataset.row)),
  "alias-remove": (target) => removeAliasRow(Number(target.dataset.row)),
  "picker-up": () => loadDir(parentDir(picker.currentDir)).catch(() => {}),
  "picker-home": () => loadDir(picker.homeDir || "/").catch(() => {}),
  "picker-enter": (target) => {
    if (target.dataset.name) loadDir(joinDir(picker.currentDir, target.dataset.name)).catch(() => {});
  },
  "picker-pick": (target) => pickDir(target.dataset.path || picker.currentDir),
  "picker-cancel": () => closeDirPicker(),
};

function onBootListClick(event) {
  const target = event?.target;
  const handler = bootClickActs[target?.dataset?.bootAct ?? ""];
  if (handler) return handler(target);
  if (target === $("boot-list")) closeBootList();
}

function onBootListInput(event) {
  const target = event?.target;
  const act = target?.dataset?.bootAct ?? "";
  if (act === "at") {
    listModel.at = String(target.value ?? "").trim();
    return;
  }
  if (act !== "alias-name") return;
  const row = aliasModel.rows.find((item) => item.id === Number(target.dataset.row));
  if (!row) return;
  row.alias = String(target.value ?? "");
  renderUnits();
}

/** 提交前把文本框里的当前值同步回模型（at 与别名名是模型里唯一的「纯文字」来源）。 */
function syncModelsFromDom() {
  const atInput = $("boot-list-at");
  if (atInput) listModel.at = String(atInput.value ?? "").trim();
  for (const row of aliasModel.rows) {
    const el = aliasNameEls.get(row.id);
    if (el) row.alias = String(el.value ?? "");
  }
}

// ---------- 校验结果渲染（原口径不变） ----------

/** 校验结果 → 展示行（不可用/ok/errors/warnings/sessions；行号与文件名原样来自 plugin 返回）。 */
function bootValidationLines(validation) {
  if (!validation || validation.available !== true) {
    const reason = validation?.error?.message ?? "unknown";
    return { available: false, head: t("bootList.validateUnavailable", { message: reason }), items: [], sessions: null };
  }
  const items = [];
  const renderIssue = (issue, className) => {
    const whereParts = [];
    const file = baseName(issue?.file);
    if (file) whereParts.push(file);
    if (Number.isInteger(issue?.line)) whereParts.push(t("bootList.lineN", { line: issue.line }));
    items.push({
      className,
      text: t("bootList.issueLine", { where: whereParts.join(" ") || "-", message: issue?.message ?? "" }),
    });
  };
  for (const issue of validation.errors ?? []) renderIssue(issue, "boot-issue boot-issue-error");
  for (const issue of validation.warnings ?? []) renderIssue(issue, "boot-issue boot-issue-warning");
  const sessions = Array.isArray(validation.sessions) ? validation.sessions.length : 0;
  return { available: true, ok: validation.ok === true, items, sessions };
}

function renderBootValidation(validation, { viaSave = false } = {}) {
  const box = $("boot-validation");
  if (!box) return;
  clearBox(box);
  const view = bootValidationLines(validation);
  if (!view.available) {
    line(box, view.head, "hint small boot-degrade");
    return;
  }
  const headKey = view.ok
    ? viaSave
      ? "bootList.validateViaSaveOk"
      : "bootList.validateOk"
    : viaSave
      ? "bootList.validateViaSaveFailed"
      : "bootList.validateFailed";
  line(box, t(headKey), view.ok ? "boot-ok" : "boot-err");
  if (!view.items.length) line(box, t("bootList.noIssues"), "hint small");
  for (const item of view.items) line(box, item.text, item.className);
  line(box, t("bootList.sessionsCount", { count: view.sessions ?? 0 }), "hint small");
}

function readErrorNotes(entry, emptyKey) {
  const notes = [];
  if (!entry || entry.exists !== true) notes.push(t(emptyKey));
  if (entry?.tooLarge) notes.push(t("bootList.tooLarge", { bytes: entry.bytes ?? "?" }));
  if (entry?.readError) notes.push(t("bootList.readError", { message: entry.readError }));
  return notes;
}

function renderBootList(data, { viaSave = false } = {}) {
  const files = data?.files ?? {};
  const list = files.list ?? {};
  const aliases = files.aliases ?? {};
  const sessions = files.sessions ?? {};
  aliasModel = parseAliasContent(typeof aliases.content === "string" ? aliases.content : "");
  listModel = parseListContent(typeof list.content === "string" ? list.content : "", aliasModel.rows);
  closeDirPicker();
  renderBootStructure();
  const notes = [...readErrorNotes(list, "bootList.emptyFileHint"), ...readErrorNotes(aliases, "bootList.notPresent")];
  $("boot-list-status").textContent = notes.join(" · ");
  const body = $("boot-sessions-body");
  clearBox(body);
  line(body, t("bootList.sessionsReadOnly"), "hint small");
  if (sessions.tooLarge) line(body, t("bootList.tooLarge", { bytes: sessions.bytes ?? "?" }), "hint small");
  else if (typeof sessions.content === "string") body.append(mk("pre", "boot-pointers", sessions.content));
  else if (sessions.readError) line(body, t("bootList.readError", { message: sessions.readError }), "hint small");
  else line(body, t("bootList.notPresent"), "hint small");
  renderBootValidation(data?.validation ?? null, { viaSave });
}

async function loadBootList() {
  const status = $("boot-list-status");
  listLoaded = false;
  if (status) status.textContent = t("bootList.loading");
  try {
    const data = await api(endpointPath("ops-boot-list-get"));
    listLoaded = true;
    renderBootList(data);
  } catch (err) {
    if (status) status.textContent = t("bootList.readError", { message: tError(err) });
    const box = $("boot-validation");
    clearBox(box);
    line(box, t("bootList.readError", { message: tError(err) }), "hint small boot-degrade");
  }
}

async function submitBootList(validateOnly) {
  const status = $("boot-list-status");
  if (!listLoaded) {
    const message = t("bootList.notLoaded");
    if (status) status.textContent = message;
    toast(message);
    return;
  }
  syncModelsFromDom();
  const payload = {
    listContent: serializeListContent(listModel, aliasModel.rows),
    aliasesContent: serializeAliasContent(aliasModel),
  };
  if (validateOnly) payload.validateOnly = true;
  if (validateOnly && status) status.textContent = t("bootList.validating");
  try {
    const data = await api(endpointPath("ops-boot-list-put"), { method: "PUT", body: payload });
    if (validateOnly) {
      renderBootValidation(data?.validation ?? null);
      const validation = data?.validation;
      const message =
        validation?.available !== true
          ? t("bootList.validateUnavailable", { message: validation?.error?.message ?? "-" })
          : validation?.ok === true
            ? t("bootList.validateOk")
            : t("bootList.validateFailed");
      if (status) status.textContent = message;
      return;
    }
    renderBootList(data, { viaSave: true });
    const backup = Array.isArray(data?.backups) ? data.backups[0] : null;
    const message = backup ? t("bootList.saved", { backup }) : t("bootList.savedNoBackup");
    if (status) status.textContent = message;
    toast(message);
  } catch (err) {
    const message = t("bootList.saveFailed", { message: tError(err) });
    if (status) status.textContent = message;
    toast(message);
  }
}

export function openBootList() {
  $("boot-list").hidden = false;
  loadBootList().catch(() => {});
}

export function closeBootList() {
  closeDirPicker();
  $("boot-list").hidden = true;
}

// ---------- 开机指令（INBOX.md） ----------

function currentSessionCwd() {
  return state.session?.cwd ?? state.sessions.find((row) => row.id === state.sessionId)?.cwd ?? null;
}

function inboxStateText(inbox) {
  const reason = inbox?.reason ?? "-";
  const state = inbox?.state;
  // 不用 switch 分派状态：check-protocol 会把 web 源码里的 case 标签当作 SSE 事件消费抽取。
  if (state === "pending") return t("bootInbox.statePending");
  if (state === "stale") return t("bootInbox.stateStale");
  if (state === "consumed") return t("bootInbox.stateConsumed");
  if (state === "none") return t("bootInbox.stateNone");
  return t("bootInbox.stateUnknown", { reason });
}

function consumptionText(consumption) {
  if (!consumption) return t("bootInbox.consumedNone");
  if (consumption.mapped === false) {
    return t("bootInbox.consumedUnmapped", { reason: consumption.reason ?? "-" });
  }
  if (!consumption.archiveCount) return t("bootInbox.consumedNone");
  const latest = consumption.latestConsumedAt ?? consumption.latestArchive ?? "-";
  return t("bootInbox.consumedCount", { count: consumption.archiveCount, latest });
}

function renderBootInbox(data) {
  $("boot-inbox-path").textContent = data?.cwd ?? inboxCwd ?? "";
  const inbox = data?.inbox ?? {};
  $("boot-inbox-text").value = typeof inbox.content === "string" ? inbox.content : "";
  const statusParts = [`${t("bootInbox.stateLabel")}: ${inboxStateText(inbox)}`];
  if (inbox.exists) {
    const age =
      typeof inbox.ageMs === "number"
        ? t("time.hoursAgo", { n: Math.max(0, Math.round(inbox.ageMs / 3_600_000)) })
        : "-";
    statusParts.push(t("bootInbox.statLine", { mtime: inbox.mtime ?? "-", age }));
    statusParts.push(inbox.willInject ? t("bootInbox.willInject") : t("bootInbox.noInject"));
  }
  if (inbox.tooLarge) statusParts.push(t("bootInbox.tooLarge"));
  if (inbox.readError) statusParts.push(t("bootInbox.loadFailed", { message: inbox.readError }));
  $("boot-inbox-status").textContent = statusParts.join(" · ");

  const consumptionBody = $("boot-inbox-consumption-body");
  clearBox(consumptionBody);
  line(consumptionBody, consumptionText(data?.consumption), "hint small");
  line(consumptionBody, t("bootInbox.consumedHonest"), "hint small");

  const pointers = data?.pointers ?? {};
  const pre = $("boot-inbox-pointers");
  if (pointers.tooLarge) pre.textContent = t("bootInbox.tooLarge");
  else if (typeof pointers.content === "string") pre.textContent = pointers.content;
  else if (pointers.readError) pre.textContent = t("bootInbox.loadFailed", { message: pointers.readError });
  else pre.textContent = t("bootInbox.pointersNone");
}

async function loadBootInbox() {
  if (!inboxCwd) return;
  inboxLoaded = false;
  $("boot-inbox-status").textContent = t("bootInbox.loading");
  try {
    const path = `${endpointPath("workspaces-boot-inbox-get")}?cwd=${encodeURIComponent(inboxCwd)}`;
    const data = await api(path);
    inboxLoaded = true;
    renderBootInbox(data);
  } catch (err) {
    $("boot-inbox-status").textContent = t("bootInbox.loadFailed", { message: tError(err) });
  }
}

async function submitBootInbox() {
  if (!inboxCwd) return;
  if (!inboxLoaded) {
    const message = t("bootInbox.notLoaded");
    $("boot-inbox-status").textContent = message;
    toast(message);
    return;
  }
  const content = $("boot-inbox-text").value;
  const path = `${endpointPath("workspaces-boot-inbox-put")}?cwd=${encodeURIComponent(inboxCwd)}`;
  try {
    const data = await api(path, { method: "PUT", body: { content } });
    renderBootInbox(data);
    const message = t("bootInbox.saved", {
      mtime: data?.inbox?.mtime ?? "-",
      state: inboxStateText(data?.inbox ?? {}),
    });
    $("boot-inbox-status").textContent = message;
    toast(message);
  } catch (err) {
    const message = t("bootInbox.saveFailed", { message: tError(err) });
    $("boot-inbox-status").textContent = message;
    toast(message);
  }
}

export function openBootInbox(cwd = null) {
  const target = typeof cwd === "string" && cwd.trim() ? cwd : currentSessionCwd();
  if (!target) {
    toast(t("bootInbox.workspaceMissing"));
    return;
  }
  inboxCwd = target;
  inboxLoaded = false;
  $("boot-inbox").hidden = false;
  $("boot-inbox-path").textContent = target;
  $("boot-inbox-status").textContent = t("bootInbox.loading");
  $("boot-inbox-text").value = "";
  loadBootInbox().catch(() => {});
}

export function closeBootInbox() {
  $("boot-inbox").hidden = true;
}

/** panels.js#bindPanels 调用的接线入口（按钮 id 与 index.html 一一对应；菜单项接线在 dialogs.js）。 */
export function bindBootPanel() {
  $("btn-boot-list")?.addEventListener("click", () => openBootList());
  $("btn-boot-list-reload")?.addEventListener("click", () => {
    loadBootList().catch(() => {});
  });
  $("btn-boot-list-validate")?.addEventListener("click", () => {
    submitBootList(true).catch(() => {});
  });
  $("btn-boot-list-close")?.addEventListener("click", closeBootList);
  $("boot-list")?.addEventListener("click", onBootListClick);
  $("boot-list")?.addEventListener("input", onBootListInput);
  onLocaleChange(() => {
    const root = $("boot-list");
    if (!root || root.hidden) return;
    renderBootStructure();
    if (picker.open) renderPicker();
  });
  $("boot-list-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitBootList(false).catch(() => {});
  });
  $("btn-boot-inbox-reload")?.addEventListener("click", () => {
    loadBootInbox().catch(() => {});
  });
  $("btn-boot-inbox-close")?.addEventListener("click", closeBootInbox);
  $("boot-inbox")?.addEventListener("click", (event) => {
    if (event.target === $("boot-inbox")) closeBootInbox();
  });
  $("boot-inbox-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitBootInbox().catch(() => {});
  });
}
