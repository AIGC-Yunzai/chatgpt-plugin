# 02: 合并群固定 tools 声明列表与受限工具内自查加固

**What to build:** 在开启「群组消息合并」（`groupMerge: true`）的群聊中固定 `tools` 声明列表，防止主人与普通群友交替发言抖动 `tools` 前缀进而击穿整群共享的**静态基线**与历史缓存；同时把被延后过滤的沙箱与群管工具的**提问者闸**落实到执行入口的**工具内自查**，确保权限安全不降级。

**Blocked by:** None (可立即开工)

**Status:** done

- [x] `collectTools` 接收透传自请求通道配置视图的 `groupMerge` 选项（不硬编码读模块级 `Config.groupMerge`），仅当 `e.isGroup && groupMerge` 为真时，跳过主人独占沙箱（本地/远程/Vercel 沙箱，对应 `*MasterOnly` 开关）与群管 `masterOnlyKeys`（`KickOut`、`HandleMsg`）在注册层的**提问者闸**过滤；**Bot 闸**（Bot 是否本群管理员/群主）仍严格留在注册层把关
- [x] 非合并群（`e.isGroup && !groupMerge`）与私聊（`!e.isGroup`）完全保持原有注册层过滤行为，不向普通用户暴露主人专属工具声明
- [x] 抽取轻量沙箱主人守卫 helper，在 `LocalSandboxTool`、`RemoteSandboxTool`、`VercelSandboxTool` 的 `func` 入口最前端（**必须在 `buildSandboxSubAgentPlan` 与 `sendCallForward` 之前直接 `return`**）执行**工具内自查**：当对应 `*MasterOnly` 为真且 `!e?.isMaster` 时返回明确权限不足提示且无任何副作用
- [x] 为 `HandleMessageMsgTool`（`utils/tools/HandleMessageMsgTool.js`）在 `func` 入口首行补齐**工具内自查**（复用 `utils/tools/groupAdminToolContext.js` 的 `resolveGroupToolContext(e, { requireAdmin: true })`，校验 `e.isMaster || ['admin', 'owner'].includes(e.sender?.role)`）
- [x] 加固 `KickOutTool`（`utils/tools/KickOutTool.js`）：改纯读服务端事件 `e` 校验相同**提问者闸**（绝不信任模型传入的 `opts.isAdmin`/`opts.sender`），关闭普通群友 `sender == qq` 自踢旁路，并同步收口 `KickOutTool` 的 `isPunish` 描述与拒绝提示文案；同步调整受影响的既有测试（`test/groupAdminTools.test.js`、`test/toolContext.test.js`）
- [x] 验收测试覆盖：`groupMerge: true` 群聊中主人与普通群友得到的 `tools` 声明列表完全一致；普通群友调用受限沙箱、`HandleMessageMsgTool` 与 `KickOutTool`（含自踢参数）均被执行层拒绝且无副作用；`groupMerge: false` 与私聊下普通用户声明列表不包含上述受限工具；`npm run check` 全绿

## Comments

- **实现与验收覆盖**：
  - `model/core.js`：`toolOptions` 透传通道配置视图的 `groupMerge: Boolean(Config.groupMerge)`，`collectTools` 接收 `groupMerge = false` 且仅在 `e?.isGroup && groupMerge` 时跳过三沙箱与 `KickOut`/`HandleMsg` 的**提问者闸**，**Bot 闸**仍留在注册层。
  - `utils/tools/sandboxMasterGuard.js` + `LocalSandboxTool.js` / `RemoteSandboxTool.js` / `VercelSandboxTool.js`：在 `func` 首行（`buildSandboxSubAgentPlan` 与 `sendCallForward` 之前）拦截非主人调用。
  - `utils/tools/HandleMessageMsgTool.js`：`func` 首行复用 `resolveGroupToolContext(e, { requireAdmin: true })`。
  - `utils/tools/KickOutTool.js`：改纯读服务端事件 `e` 校验主人或本群群管，关闭普通群友自踢旁路，收口 `isPunish` 描述与拒绝文案。
  - 验收用例：新增 `test/groupMergeFixedTools.test.mjs`（已挂入 `package.json` `test:group-reply`），并同步更新 `test/groupAdminTools.test.js` 与 `test/toolContext.test.js`（44/44 通过，`npm.cmd run check` 全绿）。
- **双轴审查与收敛**：
  - Standards 审查：无硬违规（局部命名/复用建议属低风险判断项，按止损原则不跨模块扩大改动）。
  - Spec 审查：指出 `collectTools` 解构默认值 `groupMerge = Boolean(Config.groupMerge)` 会在未传参时回退读模块级 `Config`（已改为 `groupMerge = false`）及 `groupId != null` 显式判空（已补齐），复测通过。
