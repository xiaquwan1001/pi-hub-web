// 开机名单 / 开机指令面板（boot-GUI hub 侧 R3，user-todo-20261222）。
// 入口：设置弹层「开机名单」（编辑 boot-list.txt / boot-aliases.tsv，试算只调 plugin 校验）；
// 会话 ⋯ 菜单 / 工作区组头 ⋮ 菜单「开机指令」（编辑 <cwd>/.pi/boot/INBOX.md，展示 mtime/状态/只读 pointers）。
// 约束：所有文本写入走 textContent/value（不拼 innerHTML）；调端点一律 endpointPath(契约 id)；
// 校验/试算结果只如实展示服务端返回的 validation（available:false 不伪造 ok，errors/warnings 带行号）。

import { $, state } from "./state.js";
import { api, toast } from "./net.js";
import { endpointPath } from "./protocol-path.js";
import { t, tError } from "./i18n.js";

let inboxCwd = null;
let listLoaded = false;
let inboxLoaded = false;

function clearBox(el) {
  if (el) el.textContent = "";
}

function line(container, text, className = "") {
  if (!container) return null;
  const div = document.createElement("div");
  if (className) div.className = className;
  div.textContent = text;
  container.append(div);
  return div;
}

function baseName(file) {
  if (typeof file !== "string" || !file) return "";
  const parts = file.split("/");
  return parts[parts.length - 1] || file;
}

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
  return {
    available: true,
    ok: validation.ok === true,
    items,
    sessions: Array.isArray(validation.sessions) ? validation.sessions.length : 0,
  };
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
  $("boot-list-text").value = typeof list.content === "string" ? list.content : "";
  $("boot-aliases-text").value = typeof aliases.content === "string" ? aliases.content : "";
  const notes = [
    ...readErrorNotes(list, "bootList.emptyFileHint"),
    ...readErrorNotes(aliases, "bootList.notPresent"),
  ];
  $("boot-list-status").textContent = notes.join(" · ");
  const body = $("boot-sessions-body");
  clearBox(body);
  line(body, t("bootList.sessionsReadOnly"), "hint small");
  if (sessions.tooLarge) line(body, t("bootList.tooLarge", { bytes: sessions.bytes ?? "?" }), "hint small");
  else if (typeof sessions.content === "string") {
    const pre = document.createElement("pre");
    pre.className = "boot-pointers";
    pre.textContent = sessions.content;
    body.append(pre);
  } else if (sessions.readError) line(body, t("bootList.readError", { message: sessions.readError }), "hint small");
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
  const payload = {
    listContent: $("boot-list-text").value,
    aliasesContent: $("boot-aliases-text").value,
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
  $("boot-list")?.addEventListener("click", (event) => {
    if (event.target === $("boot-list")) closeBootList();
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
