# 02: 主对话路由接入、失败回退兼容与全部会话指令及跟随链路适配

**What to build:** 将主对话、失败回退、全部按账号隔离的会话指令（重点含 `#chatgpt清除前x条对话`）以及 5 处非指令「跟随当前对话模型」链路统一接入 `resolveProviderForEvent`，确保各 Bot 账号真正按各自绑定的模型提供商独立对话、独立管理上下文且不因全局回退跨协议而报错。

**Blocked by:** 01: 提供商账号绑定核心模型、保存查重与锅巴面板配置

**Status:** done

- [x] 主对话入口 `abstractChat` 改用 `resolveProviderForEvent(e, providerSource)` 解析主提供商并写入 `e.modelProviderId`；`Core.sendMessage` 在未显式传入 `use` 时同样走 `resolveProviderForEvent(e, source)`，防止非 `abstractChat` 调用绕过绑定。
- [x] `Core.sendMessage` 的失败回退兼容账号绑定场景：当命中的主提供商不是全局 `defaultProviderId` 时，仅在全局 `fallbackProviderId` 与当前主条目「同协议且不同 ID」时启用回退；跨协议或撞上同一 ID 时安全跳过回退而不抛错（全局默认与回退的保存期同协议互斥校验保持不变）。
- [x] 5 处按账号隔离的会话指令统一改按 `resolveProviderForEvent(e)` 解析目标提供商与 Redis Key，不误删或误读全局默认条目：
  - `#chatgpt清除前x条对话`（`clearContextByCount` 及同正则变体）
  - `#结束对话`（`destroyConversations` / `ConversationManager.endConversation`，含 `#新开对话` / `#摧毁对话` / `#毁灭对话` / `#完结对话` 同正则变体）
  - `#chatgpt对话列表`（`getAllConversations` / `getConversations`）
  - `#chatgpt加入对话`（`joinConversation`）
  - `#chatgpt(导出)聊天记录`（`apps/history.js` `history`）
- [x] `#结束全部对话` 保持清空全部提供商的既有作用范围不变（其内部 `endAllConversations` 的 `all === false` 分支同步改用 `resolveProviderForEvent(e).id`）；`#chatgpt切换` 与 `#chatgpt使用设定` 保持仅操作全局默认提供商不变。
- [x] 5 处非指令 `'current'` / 事件链路同步跟随当前账号命中的提供商（注：`avatarReply` 与对话内工具链已读取 `profile.id` / `e.modelProviderId`，随主入口自动跟随；后台无用户事件的每日记忆提炼与压缩保持跟随全局默认）：
  - 定时/循环任务（`ScheduleTaskPlugin` 携带 `self_id` 走统一解析）
  - 记忆 V2 的 LLM 召回（`utils/memory/recall.js` 在 `memoryRecallProvider === 'current'` 时先按 `e` 解析再传给 `SubLLM`）
  - 群聊自主回复判断（`utils/groupReply.js` 在 `groupReply.provider === 'current'` 时按群上下文 `self_id` 解析）
  - Markdown 尾部当前模型展示（`apps/md.js` `transUse` 接收 `e` / `providerId`）
  - 回复建议生成（`utils/chat.js` `generateSuggestedResponse` 接收当前 `providerId`）
- [x] 配套集成测试（内存 Redis mock + 公开入口）覆盖主对话路由、`Core.sendMessage` 缺省 `use` 路由、回退兼容跳过、5 处会话指令隔离（含 `#chatgpt清除前x条对话`）、`#结束全部对话` 原范围保持以及 5 处非指令链路跟随，且全仓 `npm run check` 通过。

## Comments

- 实现与测试对应：
  - `apps/chat.js` 与 `model/core.js`：接入 `resolveProviderForEvent` 并放宽账号绑定命中的全局回退跨协议/同 ID 校验；`test/providerBotBinding.test.mjs` 前 2 个用例覆盖。
  - `apps/chat.js`、`model/conversation.js`、`apps/history.js`：5 处会话指令与 `endAllConversations(all === false)` 改按 `resolveProviderForEvent(e)` 解析，`#结束全部对话` 保持清全量；`test/providerBotBinding.test.mjs` 第 3 个用例覆盖。
  - `apps/ScheduleTaskPlugin.js`、`utils/memory/recall.js`、`utils/groupReply.js`、`apps/md.js`、`utils/chat.js`：5 处非指令 `'current'` / 事件链路同步跟随当前账号命中提供商；`test/providerBotBinding.test.mjs` 第 4、5 个用例覆盖，已接入 `package.json` 的 `test:providers`。
- 双轴审查结论：Standards 轴硬违规 0 处（顺手补齐 `test/providerBotBinding.test.mjs` 的 `Config` 测试桩 `providerDefaults`/`save`/`commit`；3 处 `'current'` 分派暂不跨模块抽象以避免过度改动）；Spec 轴零发现，全部 6 项验收通过。全量 `npm.cmd run check` 通过。
