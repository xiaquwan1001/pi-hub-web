// 网页端的轻量 markdown 渲染器：先转义再拼标签，代码块整体转义（无第三方依赖、无 DOM 依赖）。
// 单独成文件是为了能在 node 里直接 import 单测（`test/markdown.mjs`），app.js 只负责挂载。
"use strict";

import { t } from "./i18n.js";
import { endpointPath } from "./protocol-path.js";
import { findFileRefs } from "./model-filelinks.js";

/**
 * 代码块复制内容（B-30 / R2-33；跨端夹具 `code-block-copy-*`）：只给代码块原文，
 * **不含 language 标签、不包围栏、不拼行号**。输入可为 `{lang, code}` 或裸文本；`lang` 只为契约形状保留。
 * 渲染层（`message-bind.js` 的 `[data-copy]`）只调用本函数，不另写一份拼接。
 * @param {{lang?:string, code?:string}|string} [input]
 * @returns {string}
 */
export function codeBlockCopy(input = {}) {
  if (typeof input === "string") return input;
  const code = input?.code;
  return code == null ? "" : String(code);
}

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

function safeHref(href) {
  const raw = href.replace(/&amp;/g, "&");
  if (/^https?:\/\//i.test(raw) || /^mailto:/i.test(raw) || raw.startsWith("/")) return true;
  return false;
}

/** 输入必须是已转义文本，输出只含我们自己生成的标签。 */
export function inlineMarkdown(escaped) {
  let out = escaped;
  out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[\s(])\*([^*\s][^*\n]*)\*/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  out = out.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (match, label, href) =>
    safeHref(href) ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>` : label,
  );
  return out;
}

export function isTableSeparator(line) {
  return /^\s*\|?[\s:-]*-[\s|:-]*$/.test(line) && line.includes("-");
}

/**
 * 按「是否在行内代码内」切一行表格的单元格（GFM 同款）：反引号奇偶跟踪代码 span，
 * 代码里的 `|` 不切分（`` `--lane lsa|all` `` 必须留在同一格里）；代码外的 `\|` 是转义竖线。
 */
function splitRowCells(body) {
  const cells = [];
  let cell = "";
  let inCode = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "`") {
      inCode = !inCode;
      cell += ch;
      continue;
    }
    if (ch === "\\" && body[i + 1] === "|") {
      cell += "|";
      i += 1;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cell);
      cell = "";
      continue;
    }
    cell += ch;
  }
  cells.push(cell);
  return cells;
}

/** 拆一行表格：去掉首尾竖线后按单元格切（`\|` 是转义竖线，留在同一格内）。 */
function splitRow(row) {
  const body = row.replace(/^\s*\|/, "").replace(/\|\s*$/, "");
  return splitRowCells(body).map((c) => c.trim());
}

/**
 * 列数归一：表格的行只认表头列数（否则多出来的单元格会被浏览器摊成「无表头的第三列」）。
 * 多于表头 ⇒ 把溢出部分并回最后一格（保留原文本）；少于表头 ⇒ 补空格。
 */
function normalizeCells(cells, columns) {
  const out = cells.slice(0, columns);
  if (cells.length > columns) out[columns - 1] = cells.slice(columns - 1).join(" | ");
  while (out.length < columns) out.push("");
  return out;
}

// 左对齐是 CSS 默认，不写 class（HTML 更好读、少一半噪音）
const ALIGN_CLASS = { center: "al-c", right: "al-r" };

/** 分隔行 → 每列对齐（`---` 左、`:---:` 中、`---:` 右；缺省不写 class）。 */
function tableAligns(separator) {
  return splitRow(separator).map((cell) => {
    const t = cell.replace(/\s/g, "");
    const left = t.startsWith(":");
    const right = t.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

const alignClass = (align) => (ALIGN_CLASS[align] ? ` class="${ALIGN_CLASS[align]}"` : "");

/**
 * 正文里的文件引用 chip（B-29，web 补 + 修 X16 假绿）：`findFileRefs` 认出来的绝对路径 → `/v1/files` 链接。
 * 与安卓 `FileLinks.kt` 同判据（只认绝对路径/文件 `file://`、扩展名白名单、去尾标点、保序去重）。
 * 无引用返回空串（不占位）。`href` 保留同源链接供复制/中键；左键由 `message-bind.js` 用现有委托
 * 拦截并走与附件卡片一致的已鉴权预览链路（不再让浏览器直接导航到 403 JSON 错误页）。
 * `data-file-path`/`data-file-name` 是拦截后的目标来源（与 `attachments.js#openDraftAttachment` 同一入口）。
 */
function fileChipsHtml(source) {
  const refs = findFileRefs(source, null);
  if (!refs.length) return "";
  const chips = refs
    .map((ref) => {
      const href = `${endpointPath("files")}?path=${encodeURIComponent(ref.path)}&download=1`;
      return `<a class="file-chip" href="${escapeHtml(href)}" data-file-path="${escapeHtml(ref.path)}" data-file-name="${escapeHtml(ref.name)}" download="${escapeHtml(ref.name)}" title="${escapeHtml(ref.path)}">${escapeHtml(ref.name)}</a>`;
    })
    .join("");
  return `<div class="file-chips">${chips}</div>`;
}

/**
 * 渲染 markdown 为 HTML 字符串。
 * @param {string} source
 * @returns {string}
 */
export function renderMarkdown(source) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [];
  const flush = () => {
    if (para.length) {
      out.push(`<p>${para.map((l) => inlineMarkdown(escapeHtml(l))).join("<br>")}</p>`);
      para = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // 代码块：内容整体转义，语言标记只用于角标
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const marker = fence[1][0];
      const lang = fence[2] || "";
      const body = [];
      let closed = false;
      i += 1;
      while (i < lines.length) {
        const closing = new RegExp(`^\\s{0,3}${marker}{${fence[1].length},}\\s*$`);
        if (closing.test(lines[i])) {
          i += 1;
          closed = true;
          break;
        }
        body.push(lines[i]);
        i += 1;
      }
      // 子代理 acceptance 模式的报告块是给流水线看的元数据，不是给用户的正文：整块隐藏。
      // 只隐藏**闭合**的围栏：未闭合的按普通代码块渲染到文末，避免把后文误吞掉。
      if (closed && lang.toLowerCase() === "acceptance-report") continue;
      out.push(
        `<div class="code-card"><div class="code-head"><span>${escapeHtml(lang || "code")}</span>` +
          `<button type="button" class="copy" data-copy>${t("markdown.copy")}</button></div>` +
          `<pre><code>${escapeHtml(body.join("\n"))}</code></pre></div>`,
      );
      continue;
    }

    if (/^\s*$/.test(line)) {
      flush();
      i += 1;
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = Math.min(heading[1].length, 4);
      out.push(`<h${level}>${inlineMarkdown(escapeHtml(heading[2]))}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push("<hr />");
      i += 1;
      continue;
    }

    const quote = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      const body = [];
      while (i < lines.length) {
        const q = /^\s{0,3}>\s?(.*)$/.exec(lines[i]);
        if (!q) break;
        body.push(q[1]);
        i += 1;
      }
      out.push(`<blockquote>${inlineMarkdown(escapeHtml(body.join("\n")))}</blockquote>`);
      continue;
    }

    const bullet = /^\s{0,3}([-*+])\s+(.*)$/.exec(line);
    const numbered = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flush();
      const ordered = Boolean(numbered);
      const items = [];
      while (i < lines.length) {
        const b = ordered ? /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/.exec(lines[i]) : /^\s{0,3}([-*+])\s+(.*)$/.exec(lines[i]);
        if (!b) break;
        items.push(`<li>${inlineMarkdown(escapeHtml(b[2]))}</li>`);
        i += 1;
      }
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }

    // 表格：表头 + 分隔行才认，否则按普通段落
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flush();
      const aligns = tableAligns(lines[i + 1]);
      const cell = (tag, text, index) => `<${tag}${alignClass(aligns[index])}>${inlineMarkdown(escapeHtml(text))}</${tag}>`;
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && !/^\s*$/.test(lines[i])) {
        const cells = normalizeCells(splitRow(lines[i]), head.length);
        rows.push(`<tr>${cells.map((c, n) => cell("td", c, n)).join("")}</tr>`);
        i += 1;
      }
      // 宽表格（多列/长内容）靠外层 .table-wrap 横向滚动，不撑破消息气泡
      const headHtml = head.map((c, n) => cell("th", c, n)).join("");
      out.push(
        `<div class="table-wrap"><table><thead><tr>${headHtml}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`,
      );
      continue;
    }

    para.push(line);
    i += 1;
  }
  flush();
  return out.join("") + fileChipsHtml(source);
}
