// 插件总览视图（dual-client-align-r2 B-16；U3=A：web 补三段只读，消费 /v1/plugins + /v1/extensions）。
// 纯叶：不碰 DOM；三段 host / hub / clients 的 legacy 降级与空段口径双端同值。
"use strict";

/** 三段唯一顺序与标题键。 */
export const PLUGINS_SECTIONS = Object.freeze([
  Object.freeze({ id: "host", titleKey: "settings.plugins.hostInstalled" }),
  Object.freeze({ id: "hub", titleKey: "settings.plugins.hubLoaded" }),
  Object.freeze({ id: "clients", titleKey: "settings.plugins.clientPoints" }),
]);

/**
 * 插件总览视图：`{legacy, warningKey, sections:[{id,titleKey,empty,oldServerUnknown}]}`。
 * - legacy=true（旧服务端无 /v1/plugins）：告警键 `settings.plugins.oldServer`；host/clients 段标 oldServerUnknown
 *   且不判空（unknown 不能伪装 empty），hub 段仍按 extensions 是否为空判 empty。
 * - legacy=false：三段按各自数据是否为空判 empty；空段由渲染层给空态文案（不占位/不伪装有内容）。
 * @param {{legacy?:boolean, host?:{total?:number}, hub?:{extensions?:any[]}, clientIntegrationPoints?:any[]}} info
 * @returns {{legacy:boolean, warningKey:string|null, sections:Array<{id:string,titleKey:string,empty:boolean,oldServerUnknown:boolean}>}}
 */
export function pluginsView(info) {
  const legacy = info?.legacy === true;
  const hostTotal = Number(info?.host?.total);
  const hubExtensions = Array.isArray(info?.hub?.extensions) ? info.hub.extensions : [];
  const clients = Array.isArray(info?.clientIntegrationPoints) ? info.clientIntegrationPoints : [];
  const emptyOf = {
    host: legacy ? false : !(Number.isFinite(hostTotal) && hostTotal > 0),
    hub: hubExtensions.length === 0,
    clients: legacy ? false : clients.length === 0,
  };
  return {
    legacy,
    warningKey: legacy ? "settings.plugins.oldServer" : null,
    sections: PLUGINS_SECTIONS.map((section) => ({
      id: section.id,
      titleKey: section.titleKey,
      empty: emptyOf[section.id],
      oldServerUnknown: legacy && section.id !== "hub",
    })),
  };
}

/** 主机段条目数（settingsPackages/extensions/npmPackages/localPackages 各段长度求和）。 */
function hostTotalOf(host) {
  if (!host || typeof host !== "object") return 0;
  const keys = ["settingsPackages", "extensions", "npmPackages", "localPackages"];
  return keys.reduce((sum, key) => sum + (Array.isArray(host[key]) ? host[key].length : 0), 0);
}

/** `/v1/plugins` + `/v1/extensions` 响应 → pluginsView 输入（plugins 缺席/失败 = legacy 降级）。 */
export function pluginsInfoFromApi(plugins, extensions) {
  const hubExtensions = Array.isArray(extensions?.extensions)
    ? extensions.extensions
    : Array.isArray(plugins?.hub?.loaded)
      ? plugins.hub.loaded
      : [];
  if (!plugins || typeof plugins !== "object" || !plugins.host) {
    return { legacy: true, host: { total: 0 }, hub: { extensions: hubExtensions }, clientIntegrationPoints: [] };
  }
  return {
    legacy: plugins.legacy === true,
    host: { ...plugins.host, total: hostTotalOf(plugins.host) },
    hub: { ...plugins.hub, extensions: hubExtensions },
    clientIntegrationPoints: Array.isArray(plugins.clientIntegrationPoints) ? plugins.clientIntegrationPoints : [],
  };
}

/** 段内展示条目名列表（非空段的只读清单；host=四类包名、hub=扩展路径、clients=接入点名）。 */
export function pluginsSectionItems(info, id) {
  const names = (rows) =>
    (Array.isArray(rows) ? rows : [])
      .map((row) => (typeof row === "string" ? row : row?.name ?? row?.path ?? row?.id ?? ""))
      .filter(Boolean);
  if (id === "host") {
    const host = info?.host ?? {};
    return names([...(host.settingsPackages ?? []), ...(host.extensions ?? []), ...(host.npmPackages ?? []), ...(host.localPackages ?? [])]);
  }
  if (id === "hub") return names(info?.hub?.extensions);
  if (id === "clients") return names(info?.clientIntegrationPoints);
  return [];
}

/** 可删除插件来源前缀（客户端只对远程/包管理源给删除按钮；本地路径不可删除）。 */
const REMOVABLE_SOURCE_PREFIXES = Object.freeze(["npm:", "git:github.com/", "https://github.com/"]);

/** 插件 source 是否可删除（npm: / git:github.com/ / https://github.com/ 形态，与服务端 normalizePluginSource 白名单同口径）。 */
export function pluginRemovableSource(source) {
  const text = typeof source === "string" ? source.trim() : "";
  return REMOVABLE_SOURCE_PREFIXES.some((prefix) => text.startsWith(prefix));
}

/** 插件操作错误码 → 客户端文案键（未登记错误码返回 null，由调用方走 tError 兜底）。 */
const PLUGIN_ERROR_KEYS = Object.freeze({
  invalid_plugin_query: "pluginAdmin.errInvalidQuery",
  invalid_plugin_source: "pluginAdmin.errInvalidSource",
  plugin_not_installed: "pluginAdmin.errNotInstalled",
  plugin_operation_busy: "pluginAdmin.errBusy",
  plugin_search_failed: "pluginAdmin.searchFailed",
  plugin_install_failed: "pluginAdmin.installFailed",
  plugin_remove_failed: "pluginAdmin.removeFailed",
  operator_required: "pluginAdmin.needOperator",
});

export function pluginAdminErrorKey(errCode) {
  return typeof errCode === "string" && Object.prototype.hasOwnProperty.call(PLUGIN_ERROR_KEYS, errCode)
    ? PLUGIN_ERROR_KEYS[errCode]
    : null;
}

/** 403 / operator_required：需要运维授权提示。 */
export function pluginAdminDenied(err) {
  return err?.status === 403 || err?.code === "operator_required";
}

/** 404/405 / 端点未知：旧服务端无插件管理端点，降级为只读。 */
export function pluginAdminUnsupported(err) {
  if (err?.code === "plugin_not_installed") return false;
  return err?.status === 404 || err?.status === 405 || ["not_found", "no_route"].includes(err?.code);
}

/**
 * 主机已安装条目（settingsPackages 保留 source；扩展 / npm / local 只读展示）。
 * @returns {Array<{name:string, source:string, removable:boolean}>}
 */
export function pluginsHostRows(info) {
  const host = info?.host ?? {};
  const labelOf = (row) => (typeof row === "string" ? row : row?.name ?? row?.path ?? row?.id ?? row?.source ?? "");
  const rows = [];
  for (const row of Array.isArray(host.settingsPackages) ? host.settingsPackages : []) {
    const source = typeof row === "string" ? row : typeof row?.source === "string" ? row.source : "";
    if (!source) continue;
    rows.push({ name: labelOf(row) || source, source, removable: pluginRemovableSource(source) });
  }
  for (const key of ["extensions", "npmPackages", "localPackages"]) {
    for (const row of Array.isArray(host[key]) ? host[key] : []) {
      const name = labelOf(row);
      if (name) rows.push({ name, source: "", removable: false });
    }
  }
  return rows;
}

/** `/v1/plugins/search` 响应 → 搜索结果行（缺 source 的脏项丢弃；字段归一为字符串）。 */
export function pluginSearchResults(data) {
  return (Array.isArray(data?.results) ? data.results : [])
    .filter((row) => row && typeof row === "object")
    .map((row) => ({
      source: String(row.source ?? ""),
      name: String(row.name ?? row.source ?? ""),
      kind: String(row.kind ?? ""),
      version: String(row.version ?? ""),
      description: String(row.description ?? ""),
    }))
    .filter((row) => row.source);
}
