# 变更记录（pi-hub-web）

> 一个 tag = 一个可安装版本；`v*` tag 触发 CI `npm pack` 并把 `dist/` 挂到 GitHub Release
> （资产名 `pi-hub-web-<version>.tgz`）。`package.json` 的 `version` 是唯一真源；`piHub.protocolVersion`
> 声明本包认哪一代线缆形状（当前 1）。发版顺序：**先改 version，再打同名 tag**；npm 发布人工走 `npm-pub publish`。

## v0.61.2 — 2026-12-18（新建会话恢复本地草稿态，首次发送才建服务端会话；无会话选模型随建会话生效）

> 注：`v0.61.1` tag 误打在 `package.json` 仍为 0.61.0 的提交上（发版时版本号替换未生效）；按「已发布 tag 不移动」保留为历史，改发 `0.61.2` 修正版本号，内容相同。

> 用户 2026-12-18 反馈回归：「每次新建会话没有发送，侧边出现一个空会话和默认名；且会出现多次」。
> 同步消费协议包 `pi-hub-protocol@1.10.1`（`boot_config_invalid` 标 legacy；`protocol.lock.json` `packageVersion` = 1.10.1）。

- **新建会话改为本地草稿态（不再点 ＋ 就 `POST /v1/sessions`）**：`actions.js` 的 `newSessionIn` / 表单提交经
  `prepareNewSession` 只做 `GET /v1/workspace?path=` 目录校验并 `resetNewDraft(cwd)`（`state.sessionId=null`、清空当前会话视图、
  草稿键切到 `n:<cwd>`、保留草稿缓冲区、关闭表单/抽屉）；重复点 ＋ 不再创建空会话（侧栏不新增行、服务端 0 次 POST）。
- **首次发送才唯一建会话**：`composer.js#ensureSession` 用当前草稿工作区 `STORE_KEYS.cwd` 建会话并立即发 prompt；
  无会话时在 `#model-select` 选的模型记 `state.pendingModel`，随首次 `POST /v1/sessions` 的 `body.model` 带上后清空（对齐安卓 r13 C3）。
- **测试**：`pi-hub-server/test/web-new-session.mjs`、`test/web-drafts.mjs`、`test/web-ui.mjs` 改为判「点 ＋ 0 POST / 发送恰 1 POST」，
  `--selftest` 阴性控制覆盖（注入「点 ＋ 就 POST」必红）。

## v0.61.0 — 2026-12-18（automation-boundaries-r1：同步协议生成物 usage 端点）

> 本仓消费的协议包 `pi-hub-protocol@1.10.0`（`protocol.lock.json` 的 `packageVersion` 1.9.1 → 1.10.0，
> `contractSha256` 随 usage 端点 / invalid_since 同步）。无产品逻辑变更。

- **协议生成物/锁同步**：`protocol.generated.js` 增 `usage` 端点路径与 `invalid_since` 错误码常量；
- **构建**：`node scripts/build.mjs` 重出 `dist/`，`--check` 与 `pack:check` 绿。

## v0.60.1 — 2026-12-18（dispatch-r17：交接 toast 按当前观察工作区收口 + 协议摘要同步）

> 计划与复核：套件根 `.pi/plans/dispatch-r17/`（w-bug/s-cont 实现，独立复核 REVIEW-server-web）；
> 本仓 lane 报告 `.pi/plans/dispatch-r17/LANE-release.md`。本仓消费的协议包 `pi-hub-protocol@1.9.1`
> （`protocol.lock.json` 的 `packageVersion` 1.9.0 → 1.9.1，`contractSha256` 随 r17 摘要同步）。

- **交接 toast 按当前观察工作区收口（w-bug，用户 2026-12-18 口径 B）**：`model.js` 新增纯函数
  `handoffToastVisible(evRow, observedCwd)`（`normalizeWorkspacePath` 归一后逐字相等且双方非空）；`app.js` `session_added` 的
  `reason==="handoff"` 分支只在事件会话 cwd 与当前观察工作区（当前会话 cwd；无当前会话时工作区选择 `store(cwd)`）匹配时才弹
  「交棒已建立」全局 toast；**插行/标新/重渲抽屉与列表统计仍全局**，别的工作区只静默插行不弹全局浮窗。
- **协议生成物同步（s-cont）**：`protocol.generated.js` / `protocol.lock.json` 随 `pi-hub-protocol@1.9.1`
  端点摘要（`resumeAfterRestart`/`allowSelfUpdate` 默认开）重生成；`node scripts/build.mjs` 重出 `dist/`，
  `--check` 与 `pack:check` 绿。
- **零其它行为变更**：未动 i18n 键表/子代理视图/上限口径；本版无新键、无硬编码 CJK 变动。

## v0.60.0 — 2026-12-18（dispatch-r15 + dispatch-r16：i18n 首期 + 子代理只读视图对齐 + 上限口径不限）

> 计划与复核：套件根 `.pi/plans/dispatch-r15/`（四子仓总门 50 PASS / 0 FAIL / rc=0；独立复核 PASS-WITH-NOTES）与
> `.pi/plans/dispatch-r16/`（admin-stuck lane）；本仓消费的协议包 `pi-hub-protocol@1.9.0`。

- **i18n 首期（X15）**：新增无依赖 ESM 键表层 `i18n.js`（`t`/`tOr`/`resolveLocale`/`normalizeLocaleMode`/`setLocale`/`applyI18nDom`，
  回退链「当前 locale 表 → zh-CN 基准表 → key 本身 + missing」，占位符 `{name}`）+ `i18n.zh-CN.js` / `i18n.en.js` 手写 zh/en 键表；
  三档 `follow`/`zh-CN`/`en`（默认 `follow`，系统非中文 → `en`），持久化 `pihub.locale`（`STORE_KEYS.locale`）；
  设置面新增语言三档 chip 行，切换即生效（不 `location.reload()`）；已翻面域 settings/drawer/composer/common/time/app/error.<code>
  与静态 HTML `data-i18n*`；`zh-CN` 基准与已验收中文逐字一致；硬编码 CJK 棘轮只降不升（817 → 778）。
- **子代理只读视图对齐主会话（X16）**：只读不变量保持（零写入口、唯一写请求仍是 steer、2s 轮询 + 世代号）；
  消息渲染与过程组折叠（在跑自动展开、用户手动优先、`child:<id>:` 折叠键空间不污染父会话）、复制（代码块复制 / 消息只读复制 /
  头部「复制全文」）、附件点击预览/下载、文件 chip、贴底跟随与「↓ 最新」回底、错误横幅保留已有正文 + 404 友好文案、
  Esc/Back 内层优先（capture 阶段）、可访问性 `aria-live`；新增共用叶子模块 `message-bind.js`，
  `scroll-anchor.js` 只认 `#messages` 容器（旁路渲染不写父会话 `scrollTop`）；`subagent.*` 键补齐 49 个。
- **上限口径不限**：与 server `maxLive = 0`（不限）同口径消费设置面/活跃清单。
- **dispatch-r16（P2-4 死键登记）**：`common.save/cancel/retry`、`app.title`、`drawer.searchClear` 就地注明「预留键，随 dialogs 翻译批次消费」，
  键值/语义不变（`check-i18n --web` 232=232 键，硬编码 778 ≤ 778）。
- **构建**：`node scripts/build.mjs` 重出 `dist/`（57 files，version `611abc79c9fbb5cd`），与 `node scripts/build.mjs --check` 同步。

## v0.59.0 — 2026-12-17（dispatch-r13/r14：过程组/全局实时/附件交互/多选/固定与压缩前历史）

- 过程组续段/组级闩锁、附件输入区/行内编辑卡片与已发附件预览下载、登录即连全局流 + 10s 轮询兜底、
  会话/轮次多选与批量分享删除、固定会话/工作区 + 压缩前历史只读视图。
