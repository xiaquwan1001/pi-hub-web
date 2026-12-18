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
