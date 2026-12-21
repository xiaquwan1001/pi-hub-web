// 草稿条数上限与转义编解码（dual-client-align-r2 B-32 / R2-36；R-5 web 补）。
// 口径逐字照安卓 `Drafts.kt`：上限 40 条（丢最早的）、键/正文里 `\` / `\n` / `\t` / `\r` 转义，
// `key \t 正文` 每行一条。纯叶：不碰 DOM/localStorage，node 可直接 import。
"use strict";

/** 草稿表上限：超过就丢最早写入的（同安卓 `DRAFT_MAX_ENTRIES`）。 */
export const DRAFT_MAX_ENTRIES = 40;

/** localStorage 里草稿键顺序索引的键（web 侧按它裁 40 条）。 */
export const DRAFTS_INDEX_STORE_KEY = "pihub.drafts.index";

/** 键/正文 → 单行转义文本（`\` → `\\`、换行 → `\n`、制表 → `\t`、回车 → `\r`）。 */
function escapeDraft(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "\\r");
}

/** 单行转义文本 → 原文（遇未知转义取后一个字符，同安卓 `unescapeDraft`）。 */
function unescapeDraft(value) {
  const src = String(value ?? "");
  let out = "";
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch !== "\\" || i + 1 >= src.length) {
      out += ch;
      continue;
    }
    const next = src[i + 1];
    if (next === "n") out += "\n";
    else if (next === "t") out += "\t";
    else if (next === "r") out += "\r";
    else out += next;
    i += 1;
  }
  return out;
}

/** 输入（`[[key, value], ...]` / `{key:value}` / `Map`）→ 有序 `[key, value]` 对数组。 */
function entriesOf(input) {
  if (input instanceof Map) return [...input.entries()].map(([k, v]) => [String(k), String(v)]);
  if (Array.isArray(input)) {
    return input.filter((e) => Array.isArray(e) && e.length >= 2).map(([k, v]) => [String(k), String(v)]);
  }
  if (input && typeof input === "object") return Object.entries(input).map(([k, v]) => [String(k), String(v)]);
  return [];
}

/**
 * 草稿表 → 持久化文本（B-32）：空白值丢弃 → `takeLast(40)` → `key \t 正文` 每行一条（转义可逆）。
 * @param {Array<[string,string]>|Record<string,string>|Map<string,string>} entries
 * @returns {string}
 */
export function encodeDrafts(entries) {
  const kept = entriesOf(entries)
    .filter(([, value]) => String(value ?? "").trim() !== "")
    .slice(-DRAFT_MAX_ENTRIES);
  return kept.map(([key, value]) => `${escapeDraft(key)}\t${escapeDraft(value)}`).join("\n");
}

/**
 * 持久化文本 → 草稿表（插入有序的普通对象）：坏行（没有 tab / 空键 / 空白正文）跳过。
 * @param {string} raw
 * @returns {Record<string, string>}
 */
export function decodeDrafts(raw) {
  const src = String(raw ?? "");
  if (!src.trim()) return {};
  const out = {};
  for (const line of src.split("\n")) {
    const i = line.indexOf("\t");
    if (i <= 0) continue;
    const key = unescapeDraft(line.slice(0, i));
    const text = unescapeDraft(line.slice(i + 1));
    if (!key || text.trim() === "") continue;
    out[key] = text;
  }
  return out;
}

/**
 * 草稿键顺序裁剪（web 侧索引接线用）：归一（去空/去重保最后出现序）→ 保留末尾 40 个，
 * 返回 `{kept, dropped}`（dropped = 需要从 localStorage 丢掉的旧键）。
 * @param {string[]} keys
 * @returns {{kept:string[], dropped:string[]}}
 */
export function capDraftKeys(keys) {
  const seen = new Set();
  const unique = [];
  for (const raw of Array.isArray(keys) ? keys : []) {
    const key = String(raw ?? "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(key);
  }
  if (unique.length <= DRAFT_MAX_ENTRIES) return { kept: unique, dropped: [] };
  return { kept: unique.slice(-DRAFT_MAX_ENTRIES), dropped: unique.slice(0, unique.length - DRAFT_MAX_ENTRIES) };
}
