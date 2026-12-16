// 消息块的纯文本小件：工具卡正文分段与思考块折叠头字数提示（从 messages.js 拆出）。

import { toolInputText } from "./model.js";

/** 卡片正文分「参数 / 输出」两段；空段不画。 */
export function toolSections(tool) {
  const sections = [];
  const input = toolInputText(tool);
  if (input) sections.push({ title: "参数", text: input, isError: false });
  if (tool.preview) sections.push({ title: tool.isError ? "错误输出" : "输出", text: tool.preview, isError: Boolean(tool.isError) });
  return sections;
}

export function thinkingHint(item) {
  if (item.streaming) return "思考中…";
  const chars = [...(item.thinking ?? "")].length;
  return chars ? `${chars} 字` : "";
}
