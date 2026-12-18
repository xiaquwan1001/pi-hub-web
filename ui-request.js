// 扩展 UI 请求的作答框（F9 扩展 UI 桥）：从 composer.js 拆出，composer.js 重导出以保持调用面不变。

import { $, state } from "./state.js";
import { api, toast } from "./net.js";
import { endpointPath } from "./protocol-path.js";
import { t } from "./i18n.js";

/** 扩展对话框的兜底占位符：服务端（扩展）给了 ev.placeholder 就用它的；没给才用统一默认文案。 */
function uiPlaceholderDefault(kind) {
  return t(kind === "editor" ? "uiRequest.placeholderEditor" : "uiRequest.placeholderInput");
}

export function renderUiRequest(ev) {
  const box = $("ui-requests");
  const wrap = document.createElement("div");
  wrap.className = "ui-request";
  const title = document.createElement("div");
  title.textContent = ev.title || ev.message || t("uiRequest.confirmNeeded");
  wrap.append(title);
  const row = document.createElement("div");
  row.className = "row";
  const answer = async (payload) => {
    try {
      await api(endpointPath("session-ui-answer", { id: state.sessionId, uiId: ev.uiId }), { method: "POST", body: payload });
      wrap.remove();
      if (!box.children.length) box.hidden = true;
    } catch (err) {
      toast(t("uiRequest.answerFailed", { message: err.message }));
    }
  };
  const button = (label, payload, cls = "btn") => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    b.addEventListener("click", () => answer(payload));
    row.append(b);
  };

  if (ev.method === "select") {
    for (const option of ev.options ?? []) {
      const value = typeof option === "string" ? option : (option.value ?? option.label);
      button(typeof option === "string" ? option : (option.label ?? String(value)), { value: String(value) });
    }
  } else if (ev.method === "confirm") {
    button(t("uiRequest.ok"), { confirmed: true }, "btn primary");
    button(t("common.cancel"), { confirmed: false });
  } else {
    // `editor` 是多行语义（pi 的 editor 请求），必须用 textarea；`input` 仍是单行。
    // 两者都优先用服务端给的 placeholder / prefill，只有 placeholder 缺省时才回退到统一文案。
    const multiline = ev.method === "editor";
    const input = document.createElement(multiline ? "textarea" : "input");
    if (multiline) input.rows = 8;
    else input.type = "text";
    input.placeholder = ev.placeholder || uiPlaceholderDefault(multiline ? "editor" : "input");
    input.value = ev.prefill ?? "";
    row.append(input);
    button(t("uiRequest.submit"), null, "btn primary");
    row.lastChild.addEventListener("click", () => answer({ value: input.value }));
  }
  button(t("common.cancel"), { cancelled: true });
  wrap.append(row);
  box.hidden = false;
  box.append(wrap);
}
