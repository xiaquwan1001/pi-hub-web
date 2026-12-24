// 自绘弹层的生命周期 + 返回键单入口（client-audit 20261224 02 R3/R4、03 W1-W4）。
//
// 14 个弹层都是 `<section class="modal" role="dialog" aria-modal="true" hidden>`，不迁原生 <dialog>
// （会撞大量 role/aria/hidden 静态与行为断言 + A12 静态锚点）：这里统一维护
//   openModal(id) / closeModal(id) / closeTopModal() / isModalOpen(id) / registerModalCloser(id, closer)
//   - 内部 LIFO 打开栈：open 记住 opener → 聚焦弹层内首个可交互元素 → hidden=false；
//     close 还焦点并按需回收历史条目；closeTopModal 统一 Esc / 浏览器返回分派（各模块注册自己的 closer）。
//   - 返回键（W4）：open 时 history.pushState({ modal: id, modalToken })，浏览器返回触发 popstate
//     ⇒ closeTopModal({ fromHistory: true })；UI 关闭（Esc / 关闭键 / 提交成功）时用 history.back()
//     回收本次压入的条目（避免残留历史条目造成「返回多次才退页」）。登录 hash 清理在 app.js 的 replaceState，
//     本模块只在需要时 pushState/back，不改它的语义。
//
// 兼容（multiplatform-adapt-r1 W-1）：modalOpened(modal) / modalClosed(modal) 仍保留，
// 只做旧调用点的焦点进入/还回，不碰栈与历史。

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const openerByModal = new WeakMap();
/** 打开栈（LIFO）：{ id, el, opener, token, pushed }。 */
const modalStack = [];
/** id → 关闭器（模块导出自己的 close 函数，统一收口各自副作用）。 */
const modalClosers = new Map();
let tokenSeq = 0;
let popstateBound = false;
let closingFromHistory = false;
/** 本模块调用 history.back() 后预期的落点 token 队列：对应 popstate 只消费不关层。 */
const expectedBackTokens = [];
/** 已打开并压入历史的 token 顺序（后进先出；关闭时按它回收条目）。 */
const historyTokenOrder = [];
/** 已关闭（UI 关闭）但历史条目尚未退掉的 token（非栈顶同时关闭时会在稍后随栈顶一起退）。 */
const closedHistoryTokens = new Set();

function currentDocument() {
  return typeof document !== "undefined" ? document : null;
}

function historyPushState(state) {
  if (typeof history === "undefined" || typeof history.pushState !== "function") return false;
  try {
    history.pushState(state, "");
    return true;
  } catch {
    return false;
  }
}

function historyBack() {
  if (typeof history === "undefined" || typeof history.back !== "function") return false;
  try {
    history.back();
    return true;
  } catch {
    return false;
  }
}

function historyModalToken() {
  if (typeof history === "undefined") return null;
  const state = history.state;
  return state && typeof state === "object" && typeof state.modalToken === "string" ? state.modalToken : null;
}

function modalElement(idOrEl) {
  if (!idOrEl) return null;
  if (typeof idOrEl !== "string") return idOrEl;
  const doc = currentDocument();
  return doc && typeof doc.getElementById === "function" ? doc.getElementById(idOrEl) : null;
}

function modalIdOf(idOrEl, el) {
  if (typeof idOrEl === "string") return idOrEl;
  return el && el.id ? el.id : "";
}

function focusFirstIn(modal, opener) {
  if (!modal) return;
  openerByModal.set(modal, opener ?? null);
  if (typeof modal.querySelectorAll !== "function") return;
  for (const el of modal.querySelectorAll(FOCUSABLE)) {
    if (el.disabled === true) continue;
    if (typeof el.closest === "function" && el.closest("[hidden]")) continue;
    if (typeof el.focus === "function") {
      el.focus();
      return;
    }
  }
}

function restoreOpener(modal, opener) {
  if (modal) openerByModal.delete(modal);
  if (!opener || opener.isConnected === false) return;
  if (typeof opener.focus === "function") opener.focus();
}

/** 弹层显示后调用：记住打开前的焦点，聚焦弹层里第一个可见的可交互元素（找不到就不抢焦点）。 */
export function modalOpened(modal) {
  const doc = typeof document !== "undefined" ? document : null;
  if (!modal || !doc) return;
  focusFirstIn(modal, doc.activeElement ?? null);
}

/** 弹层隐藏后调用：把焦点还给打开弹层前的元素（已从文档移除就不还）。 */
export function modalClosed(modal) {
  if (!modal) return;
  const opener = openerByModal.get(modal) ?? null;
  restoreOpener(modal, opener);
}

/** 注册弹层关闭器：closeTopModal() 命中栈顶 id 时调用它（由模块在自身 close 函数里 closeModal(id)）。 */
export function registerModalCloser(id, closer) {
  if (typeof id === "string" && typeof closer === "function") modalClosers.set(id, closer);
}

/** 当前是否打开（以打开栈为准；closeModal 后立刻为 false）。 */
export function isModalOpen(idOrEl) {
  const el = modalElement(idOrEl);
  const id = modalIdOf(idOrEl, el);
  return modalStack.some((entry) => entry.id === id);
}

/**
 * 打开弹层：入栈 + 记录 opener + 聚焦首个可交互元素 + hidden=false + 压一条历史。
 * 已在栈里时不重复入栈/压历史（重复 open 幂等，仍确保 visible）。
 */
export function openModal(idOrEl, options = {}) {
  const el = modalElement(idOrEl);
  const id = modalIdOf(idOrEl, el);
  if (!el || !id) return false;
  el.hidden = false;
  if (modalStack.some((entry) => entry.id === id)) return true;
  ensurePopStateBound();
  const doc = currentDocument();
  const opener = Object.prototype.hasOwnProperty.call(options, "opener")
    ? options.opener
    : doc
      ? doc.activeElement ?? null
      : null;
  const token = `modal-${++tokenSeq}`;
  const pushed = options.history !== false ? historyPushState({ modal: id, modalToken: token }) : false;
  if (pushed) historyTokenOrder.push(token);
  modalStack.push({ id, el, opener, token, pushed });
  focusFirstIn(el, opener);
  return true;
}

/**
 * 关闭指定弹层：出栈 + hidden=true + 还焦点；若它是栈顶且压过历史，回收那一条（history.back）。
 * 不在栈里时仍幂等隐藏，但不碰历史（兼容旧直接 hidden 路径）。
 */
export function closeModal(idOrEl, options = {}) {
  const el = modalElement(idOrEl);
  const id = modalIdOf(idOrEl, el);
  const index = modalStack.findIndex((entry) => entry.id === id);
  if (index < 0) {
    if (el) el.hidden = true;
    return false;
  }
  const [entry] = modalStack.splice(index, 1);
  if (entry.el) entry.el.hidden = true;
  restoreOpener(entry.el, entry.opener);
  const fromHistory = options.fromHistory === true || closingFromHistory;
  if (entry.pushed) {
    if (fromHistory) {
      // popstate 已经由浏览器退回：只把它从本地顺序表摘掉，不再 back。
      const at = historyTokenOrder.lastIndexOf(entry.token);
      if (at >= 0) historyTokenOrder.splice(at, 1);
      closedHistoryTokens.delete(entry.token);
    } else {
      closedHistoryTokens.add(entry.token);
      flushClosedHistory();
    }
  }
  return true;
}

/** 统一分派：关闭栈顶弹层（Esc / 浏览器返回共用；有注册 closer 走它，否则兜底 closeModal）。 */
export function closeTopModal(options = {}) {
  const top = modalStack[modalStack.length - 1];
  if (!top) return false;
  const fromHistory = options.fromHistory === true;
  closingFromHistory = fromHistory;
  try {
    const closer = modalClosers.get(top.id);
    if (typeof closer === "function") closer();
    if (modalStack.some((entry) => entry.id === top.id)) closeModal(top.id, { fromHistory });
  } finally {
    closingFromHistory = false;
  }
  return true;
}

/**
 * 回收已关闭弹层占用的历史条目：当前历史指针若停在已关闭的 token 上，就退一条并继续对齐；
 * 非栈顶先关时它的条目留在中间，等上面的栈顶关闭时一起退掉（避免残留导致返回多次才退页）。
 */
function flushClosedHistory() {
  const current = historyModalToken();
  if (!current) {
    while (historyTokenOrder.length && closedHistoryTokens.has(historyTokenOrder[historyTokenOrder.length - 1])) {
      closedHistoryTokens.delete(historyTokenOrder.pop());
    }
    return;
  }
  if (!closedHistoryTokens.has(current)) return;
  while (historyTokenOrder.length && historyTokenOrder[historyTokenOrder.length - 1] !== current) {
    const trailing = historyTokenOrder[historyTokenOrder.length - 1];
    if (!closedHistoryTokens.has(trailing)) break;
    historyTokenOrder.pop();
    closedHistoryTokens.delete(trailing);
  }
  if (historyTokenOrder[historyTokenOrder.length - 1] === current) {
    historyTokenOrder.pop();
    closedHistoryTokens.delete(current);
  }
  const nextToken = historyTokenOrder.length ? historyTokenOrder[historyTokenOrder.length - 1] : null;
  requestHistoryBack(nextToken);
}

function requestHistoryBack(expectedToken) {
  if (typeof history === "undefined" || typeof history.back !== "function") return;
  expectedBackTokens.push(expectedToken);
  if (!historyBack()) expectedBackTokens.pop();
}

function popStateToken(event) {
  const state = event && event.state;
  return state && typeof state === "object" && typeof state.modalToken === "string" ? state.modalToken : null;
}

function ensurePopStateBound() {
  if (popstateBound) return;
  const win = typeof window !== "undefined" ? window : null;
  if (!win || typeof win.addEventListener !== "function") return;
  win.addEventListener("popstate", onPopState);
  popstateBound = true;
}

/** 浏览器返回：关栈顶（不主动再 back）；若落在已关闭/错位的弹层条目上，继续对齐到栈顶或基准页。 */
function onPopState(event) {
  const landed = popStateToken(event);
  if (expectedBackTokens.length && expectedBackTokens[0] === landed) {
    expectedBackTokens.shift();
    flushClosedHistory();
    return;
  }
  if (modalStack.length === 0) {
    // 落在关闭后的残条上（例：非栈顶被关）：主动退到基准页，避免返回多次才退页。
    if (landed && !modalStack.some((entry) => entry.token === landed)) requestHistoryBack(null);
    return;
  }
  const top = modalStack[modalStack.length - 1];
  if (landed === top.token) return;
  closeTopModal({ fromHistory: true });
  const nextTop = modalStack[modalStack.length - 1] ?? null;
  const atToken = historyModalToken() ?? landed;
  if (atToken && (!nextTop || atToken !== nextTop.token)) {
    requestHistoryBack(nextTop && nextTop.pushed ? nextTop.token : null);
  }
}

ensurePopStateBound();
