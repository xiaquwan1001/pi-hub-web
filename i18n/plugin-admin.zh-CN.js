// 「插件管理」键表（plugin-admin）：经典脚本（仿 `i18n/pi-config.zh-CN.js`），
// 由 ESM 侧 `i18n.zh-CN.js` 副作用 import 消费（`globalThis` 取同一对象）；键集与 `plugin-admin.en.js` 逐键相等。
// 放新片段是因为主表已 799/800 行封顶（web-modules S2 800 行/模块），不往主表塞行。
globalThis.PIHUB_I18N_PLUGIN_ADMIN_ZH_CN = {
  "settings.category.gateway": "模型网关",
  "pluginAdmin.searchPlaceholder": "搜索插件（关键词 / 包名 / owner/repo）",
  "pluginAdmin.search": "搜索",
  "pluginAdmin.searching": "搜索中…",
  "pluginAdmin.searchEmpty": "没有匹配的插件",
  "pluginAdmin.searchFailed": "搜索失败：{message}",
  "pluginAdmin.resultsLabel": "搜索结果",
  "pluginAdmin.install": "安装",
  "pluginAdmin.installAria": "安装插件 {name}",
  "pluginAdmin.remove": "删除",
  "pluginAdmin.removeAria": "删除插件 {source}",
  "pluginAdmin.installConfirm": "确认安装插件 {name}（{source}）？",
  "pluginAdmin.removeConfirm": "确认删除插件 {source}？",
  "pluginAdmin.installing": "安装中…",
  "pluginAdmin.removing": "删除中…",
  "pluginAdmin.installed": "已安装 {source}（{action}）",
  "pluginAdmin.removed": "已删除 {source}（{action}）",
  "pluginAdmin.installFailed": "安装失败：{message}",
  "pluginAdmin.removeFailed": "删除失败：{message}",
  "pluginAdmin.needOperator": "需要运维授权（operator）才能搜索、安装或删除插件：请在主机运行 `pi-hub web` 重新打开浏览器完成授权。",
  "pluginAdmin.oldServer": "旧服务端：没有插件管理端点（搜索 / 安装 / 删除不可用），仅保留只读插件清单。",
  "pluginAdmin.errInvalidQuery": "搜索关键词无效（不能为空或过长）。",
  "pluginAdmin.errInvalidSource": "插件来源无效（仅支持 npm:/git:/https://github.com 等形态）。",
  "pluginAdmin.errNotInstalled": "该插件尚未安装，无法删除。",
  "pluginAdmin.errBusy": "已有插件操作正在进行，请稍后重试。"
};
