# 提供商账号绑定与现实时间缓存保活规格

> 注：本规格中「条目内 `bindBotIds`」的表单位置已由 `.scratch/dialogue-input-control-and-context-budget/spec.md` 上提至「对话 通用设置 → 输入控制与 Bot 路由」表（`providerInputControls`）；本规格中的事件路由优先级、会话指令按账号解析、回退同协议放宽以及现实时间尾部下沉机制持续生效。

Status: ready-for-agent

## Problem Statement

1. **多适配器 / 多 Bot 账号无法分流模型提供商**：当前主对话、会话指令与跟随当前模型的辅助链路统一读取全局默认提供商（`defaultProviderId`）。当同一套插件同时挂载 QQ 官方机器人与 `sf-web-trss` Web 适配器时，无法让 QQ 保持日常角色设定与工具开关，同时让 Web 端独立使用另一套角色设定、**回复通道协议**与 MCP 开关；即使手动切全局默认，也会波及另一端。
2. **现实时间与时间线每轮打碎前缀缓存**：开启「允许感知现实时间」（`getCurrentTime`）后，`Current time` 与 `Conversation timeline` 被直接拼接在 `systemPrompt` 末尾。由于当前时间每分钟变化、时间线每轮增长，导致普通协议的 `system` 前缀以及 Gemini **回复通道协议**的**静态基线**每轮发生字节变化，前缀缓存持续失效。

## Solution

1. **条目内「提供商账号绑定」**：在 4 类模型提供商（Chat API / Responses API / Claude / Gemini）的配置条目上直接增加「绑定 Bot 账号」多选字段（复用**账号候选**与 `docs/adr/0014-bot-account-candidates-from-uin.md` 的 `Bot.uin` 枚举口径）。同一 Bot 账号（`self_id`）只能绑定到一个条目，保存时跨全部提供商统一查重拦截；未绑定任何条目的账号自动回落全局默认提供商。主对话、会话指令与非指令跟随链路统一改按事件来源解析命中的提供商，并放宽绑定场景下的全局回退同协议校验。
2. **现实时间与时间线下沉至请求尾部**：将 `Current time` 与 `Conversation timeline` 从系统提示词拼接中移除。开启 Gemini **回复通道协议**时下沉至末尾同步节点，保持**静态基线**逐字节稳定；其他协议在发包前附加至本轮用户消息尾部，且不写入 Redis 会话历史。

## User Stories

1. 作为 Bot 主人，我想在锅巴的任意模型提供商条目（Chat API / Responses / Claude / Gemini）里直接勾选一个或多个 Bot 账号（如 QQ 账号、`web_adapter`），以便不同端各自使用独立的角色设定、模型、**回复通道协议**与 MCP 开关。
2. 作为 Bot 主人，我想让同一个提供商条目可以同时绑定多个 Bot 账号（如 QQ 与 Web 同时用「星璃」），也可以只绑定其中一个，未绑定的账号自动回落「默认使用的模型提供商」，以便按需灵活切换。
3. 作为 Bot 主人，当我误把同一个 Bot 账号同时勾进两个提供商条目时，我想在锅巴点保存时立刻收到清晰的冲突提示并拦截保存，避免运行期出现不可预期的覆盖。
4. 作为 Bot 主人，当我在锅巴里把某个 Bot 账号从一个条目移到另一个条目并保存时，我想两边条目的 Redis 对话历史都完好保留，后续切回时无缝续聊。
5. 作为 Bot 主人，当我在绑定了独立提供商的端上发送 `#chatgpt清除前x条对话`、`#结束对话`、`#chatgpt对话列表`、`#chatgpt加入对话` 或 `#chatgpt(导出)聊天记录` 时，我想只操作当前端命中提供商的会话记录，绝不误删或误读全局默认提供商的记录；同时保持 `#结束全部对话` 清空全部提供商的既有范围不变。
6. 作为 Bot 主人，当某端绑定的主提供商与全局「失败回退模型提供商」跨协议或恰好为同一条目时，我想该端正常对话且安全跳过回退，而不是在发请求前直接报错。
7. 作为 Bot 主人，当我在某个绑定端触发定时/循环任务、记忆 LLM 召回（设为跟随当前模型）、群聊自主回复判断（设为跟随当前模型）、Markdown 尾部模型名展示或回复建议时，我想它们都跟随当前端命中的提供商，而不是偷偷回落到全局默认。
8. 作为 Bot 主人，我想在保持开启「允许感知现实时间」的前提下，不再因为当前时间与对话时间线每轮变化而打碎前缀缓存，且不把时间文本污染进 Redis 对话历史。

## Implementation Decisions

### 1. 提供商账号绑定数据结构与校验
- **条目字段**：在 4 类提供商条目（`api`、`responses`、`claude`、`gemini`）上统一新增可选字符串数组字段 `bindBotIds`（默认 `[]`）。该字段为条目级路由元信息，**不得加入 `PROVIDER_FIELDS`**（避免经 `Config` Proxy 暴露为裸属性串义），仿 `PROVIDER_NOTE_FIELDS` 在 `normalizeProviders` 中独立白名单保留并清洗（支持数组或分隔串转数组、去空白、去重）。
- **缓存与会话 Key 稳定**：`bindBotIds` **不参与** `connectionVersion(row)` 哈希计算；原地编辑绑定关系不改变条目 `id` 与连接版本号，Redis 会话历史完全保留。
- **跨条目互斥校验**：`normalizeProviders` 跨 4 类提供商全局检查 `bindBotIds`，若同一 `botId` 出现在 2 个及以上条目中，抛出包含冲突账号与冲突条目名称的错误，阻断保存。
- **锅巴面板交互**：复用**账号候选**逻辑（以 `Bot.uin` 为真源，`Bot.bots` 仅降级取昵称与适配器展示名），将「Bot 响应白名单」与所有提供商条目的已保存 `bindBotIds` 一并回填为离线候选（标注「（当前未登录）」），在 4 类提供商 `GSubForm` 中以 `Select (mode: 'tags')` 暴露；保存时由 `normalizeProviders` 统一清洗与查重。

### 2. 统一事件路由解析与回退兼容
- **统一解析入口**：在提供商解析模块提供 `resolveProviderForEvent(e, source)`，解析优先级为：
  1. `e?.modelProviderId`（若已在当前请求链路上确定且仍存在于配置中；若已被删除则降级进入下一步）；
  2. 通过 `eventBotId(e)` 匹配各提供商条目的 `bindBotIds`；
  3. 未命中或事件无账号标识时回落 `source.defaultProviderId`。
- **核心入口对齐**：`Core.sendMessage` 在未显式传入 `use` 时同样经 `resolveProviderForEvent(e, source)` 解析主提供商，避免非 `abstractChat` 调用绕过账号绑定。
- **失败回退兼容**：当主对话命中的 `main` 为账号绑定条目（不同于全局 `defaultProviderId`）且配置了全局 `fallbackProviderId` 时，仅当 `backup.type === main.type && backup.id !== main.id` 才启用回退；若跨协议或同 ID，安全将 `backup` 置空跳过回退，不抛出不匹配错误。全局 `defaultProviderId` 与 `fallbackProviderId` 的保存期同协议互斥校验保持不变。

### 3. 会话指令与非指令跟随链路
- **主对话入口**：`abstractChat` 改用 `resolveProviderForEvent(e, providerSource)` 解析 `profile` 并写入 `e.modelProviderId`。
- **5 处按账号隔离的会话指令**：`#chatgpt清除前x条对话`、`#结束对话`（含 `#新开对话` / `#摧毁对话` / `#毁灭对话` / `#完结对话` 同正则变体）、`#chatgpt对话列表`、`#chatgpt加入对话`、`#chatgpt(导出)聊天记录` 统一改为按 `resolveProviderForEvent(e)` 解析目标提供商与 Redis Key。
- **保持不变的指令**：`#结束全部对话` 保持清空全部提供商的既有范围不变（其内部 `all === false` 分支同步改用 `resolveProviderForEvent(e).id`）；`#chatgpt切换` 与 `#chatgpt使用设定` 保持仅操作全局默认提供商。
- **5 处非指令 `'current'` 链路**：定时/循环任务（`mockE` 已带 `self_id`）、记忆 LLM 召回（`memoryRecallProvider === 'current'` 在构造 `SubLLM` 前按 `e` 解析）、群聊自主回复判断（`groupReply.provider === 'current'`，按群上下文 `self_id` 解析）、Markdown 尾部模型名展示（向 `transUse` 传入 `e` / `providerId`）、回复建议生成（向 `generateSuggestedResponse` 透传 `providerId`），统一跟随当前事件命中的提供商；无用户事件的后台每日记忆提炼与压缩保持跟随全局默认。

### 4. 现实时间与对话时间线下沉保缓存
- 将 `Config.getCurrentTime` 构造的 `Current time: ...` 与 `Conversation timeline:` 文本块从 `mergeSystemPrompt` 拆出，不再拼入 `systemPrompt`（可抽轻量共享模块负责构建时间块与非破坏性副本拼接，避免 4 家客户端重复实现）。
- **以 `option.timeContext` 独立下传（不改写 `prompt`）**：不直接在核心层拼接 `prompt` / `promptForClaude`，避免污染客户端 `upsertMessage` 历史存储、避免干扰 `geminiForceToolKeywords` 关键词匹配、避免破坏引用图时的空 `prompt` 兜底文案，并保证主备回退重试时不重复拼接。
- **Gemini 开启回复通道协议**：通过 `CustomGoogleGeminiClient` 将 `timeContext` 与 `contextInjection` 同口径透传至 `projectReplyChannelContents` 全部 3 处 `makeSyncPair`（空历史、首轮、多轮），以独立字段 `time_context` 写入末尾同步节点 `content`（与 `context_injection` 并列正交，不写入首轮**静态基线** `init_world`），确保跨轮前缀逐字节不变。
- **普通 Gemini（含回复通道旁路）/ Claude / Chat API / Responses**：4 家本地客户端在构造出站请求体时，仅对出站消息数组的**浅/深拷贝副本**操作，定位当轮**最后一条普通用户消息**（跳过 `functionResponse` / `tool_result` / `function_call_output` 工具返回块；若无普通用户消息如 `responsesStore === true` 的纯工具返回轮则安全跳过），兼容纯文本与多模态内容数组并临时附加 `option.timeContext`；绝不原地修改共享输入数组（防多轮工具调用重复拼接），历史记录与 Redis 持久化只保留原始用户消息。

## Testing Decisions

全部测试只验证外部可观察行为，优先复用仓库既有测试形态与缝隙：

1. **配置归一化与路由解析缝隙**（参照 `test/providerConfig.test.js`）：
   - 覆盖 4 类提供商 `bindBotIds` 清洗去重、修改 `bindBotIds` 不改变 `connectionVersion`、同一账号跨条目/跨协议重复绑定在 `normalizeProviders` 报错拦截。
   - 覆盖 `resolveProviderForEvent` 的绑定命中、未命中回落默认、无 `self_id` 回落默认、`e.modelProviderId` 透传优先。
2. **失败回退与会话/事件联动缝隙**（内存 Redis mock + 公开入口）：
   - 覆盖命中绑定条目时全局 `fallbackProviderId` 同协议启用、跨协议或同 ID 安全跳过不抛错。
   - 覆盖 5 处会话指令（重点含 `#chatgpt清除前x条对话`）仅读写当前账号命中提供商的 Redis Key、不误伤全局默认条目；验证 `#结束全部对话` 保持清理全部提供商；验证 5 处非指令 `'current'` 链路跟随绑定条目。
3. **锅巴面板候选缝隙**（复用 `test/botReplyWhitelist.test.mjs` 子进程缝隙）：
   - 覆盖 4 类提供商 `GSubForm` 暴露账号绑定多选框，候选取自 `Bot.uin` 且不混入 `Bot.bots` 脏键，已保存的离线账号正确回填。
4. **现实时间下沉与前缀缓存缝隙**（参照 `test/geminiReplyChannel.test.mjs` 与核心发送单测）：
   - 验证开启 `getCurrentTime` 时，系统提示词与 Gemini **回复通道协议**首轮**静态基线**均不含 `Current time` / `Conversation timeline`；
   - 验证时间块在**回复通道协议**下出现在末尾同步节点，在非回复通道协议下出现在当轮请求用户消息尾部且不污染持久化历史。

## Out of Scope

- 不支持按 `user_id`（用户级）或按群号的提供商路由规则（仅按 Bot 账号 `self_id` 绑定）。
- 不为每个提供商条目新增独立的专属 `fallbackProviderId` 字段（沿用全局回退 + 兼容跳过策略）。
- 不改动 `#结束全部对话`、`#chatgpt切换`、`#chatgpt使用设定`、`#OpenAI余额`、`#chatgpt查看当前配置` 的既有全局作用范围。
- 不修改 `sf-web-trss` / `sf-web-trss-web` / `qq-official-bot-plugin` / `TRSS-Yunzai-NapC` 外部参考项目代码。

## Further Notes

- 术语已同步沉淀至 `GLOSSARY.md`（新增「提供商账号绑定」，更新「账号候选」）。
- 前置源码调研已结论沉淀于本文与对应任务票。
- 遵循 `docs/adr/0014-bot-account-candidates-from-uin.md`：账号候选严禁遍历 `Bot.bots` 键，统一以 `Bot.uin` 为真源。
