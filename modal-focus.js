// 自绘弹层的焦点 helper（multiplatform-adapt-r1 W-1 部分修复）。
//
// 14 个弹层都是 `<section class="modal" role="dialog" aria-modal="true" hidden>`，不迁原生 <dialog>
// （会撞大量 role/aria/hidden 静态与行为断言 + A12 静态锚点）：先给 settings / ops-panel /
// pi-config-panel / usage-stats / first-run 补「打开时聚焦弹层内第一个可交互元素 + 关闭后还焦点」。
// 显隐仍由各模块自己写 `hidden`，这里不改开关语义；Esc 统一由 dialogs.js 的全局 keydown 分派。

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const openerByModal = new WeakMap();

/** 弹层显示后调用：记住打开前的焦点，聚焦弹层里第一个可见的可交互元素（找不到就不抢焦点）。 */
export function modalOpened(modal) {
  const doc = typeof document !== "undefined" ? document : null;
  if (!modal || !doc) return;
  openerByModal.set(modal, doc.activeElement ?? null);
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

/** 弹层隐藏后调用：把焦点还给打开弹层前的元素（已从文档移除就不还）。 */
export function modalClosed(modal) {
  if (!modal) return;
  const opener = openerByModal.get(modal) ?? null;
  openerByModal.delete(modal);
  if (!opener || opener.isConnected === false) return;
  if (typeof opener.focus === "function") opener.focus();
}
