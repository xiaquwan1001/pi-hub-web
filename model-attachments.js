// 附件卡片点击去向的唯一判据（platform-intent-r1 B-5，纯函数）：与安卓
// `Attachments.kt#attachmentTapAction` 同一张真值表（图片 / hub 路径 / 本地 uri / 失效四态）。
// 为什么单独一个模型层叶子：`attachments.js` 是 DOM 渲染层（A6 要求模型层 DOM-free），
// 渲染层只按这里的返回值分派查看器 / 预览面板，不各写一份分支。
"use strict";

/** 点击去向动作枚举（值即返回值；字符串常量便于单测与跨端对账）。 */
export const ATTACHMENT_TAP_ACTIONS = Object.freeze({
  /** 图片且有可看的源（本地 data URL 或 hub 路径）⇒ 全屏图片查看器。 */
  PREVIEW_IMAGE: "preview-image",
  /** 有 hub 路径的非图文档 ⇒ 右侧预览面板（面板内给下载入口）。 */
  PREVIEW_PANEL: "preview-panel",
  /** 只有本地 src（输入区新选图片的 data URL，尚无 hub 路径）⇒ 全屏图片查看器。 */
  OPEN_LOCAL: "open-local",
  /** 既无 hub 路径也无本地 src（老客户端只有文件名的失效附件）⇒ 预览面板给明确提示，绝不无反应。 */
  EXPIRED: "expired",
});

/**
 * @param {{isImage?: boolean, src?: string|null, path?: string|null}} att
 * @returns {"preview-image"|"preview-panel"|"open-local"|"expired"}
 */
export function attachmentTapAction(att) {
  const isImage = Boolean(att?.isImage);
  const src = String(att?.src ?? "").trim();
  const path = String(att?.path ?? "").trim();
  if (isImage && (src || path)) return ATTACHMENT_TAP_ACTIONS.PREVIEW_IMAGE;
  if (path) return ATTACHMENT_TAP_ACTIONS.PREVIEW_PANEL;
  if (src) return ATTACHMENT_TAP_ACTIONS.OPEN_LOCAL;
  return ATTACHMENT_TAP_ACTIONS.EXPIRED;
}

// ---------- 附件配额预检（B-31 / R2-34，web 补；与安卓 Attachments.kt 同参同键）----------

/** 一次最多 5 个附件、其中图片最多 4 张、文档单文件 ≤32 MB（同安卓 MAX_*）。 */
export const MAX_ATTACHMENTS = 5;
export const MAX_IMAGE_ATTACHMENTS = 4;
export const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;

/**
 * 单条附件配额判定（纯函数，返回拒绝文案键；`null` = 可以收）：与安卓 `attachmentReject` 同参同序
 * （先图片数、再文档体积、最后总件数）。边界 `size === 32*1024*1024` 放行；第 5 件拒。
 * @param {number} imageCount 现有图片数
 * @param {number} totalCount 现有总件数
 * @param {boolean} isImage 本条是否图片
 * @param {number} size 本条字节数
 * @returns {"attach.reject.imageLimit"|"attach.reject.fileTooLarge"|"attach.reject.totalLimit"|null}
 */
export function attachmentQuota(imageCount, totalCount, isImage, size) {
  const images = Number(imageCount) || 0;
  const total = Number(totalCount) || 0;
  const bytes = Number(size) || 0;
  if (isImage === true && images >= MAX_IMAGE_ATTACHMENTS) return "attach.reject.imageLimit";
  if (isImage !== true && bytes > MAX_ATTACHMENT_BYTES) return "attach.reject.fileTooLarge";
  if (total >= MAX_ATTACHMENTS) return "attach.reject.totalLimit";
  return null;
}
