# 03: 现实时间与对话时间线下沉至请求尾部保前缀缓存

**What to build:** 将开启「允许感知现实时间」（`getCurrentTime`）时生成的 `Current time` 与 `Conversation timeline` 从系统提示词中移出并下沉至请求尾部，彻底消除其每分钟/每轮变化对前缀缓存（含 Gemini **回复通道协议**首轮**静态基线**）的破坏，同时保证时间文本不污染 Redis 会话历史。

**Blocked by:** None (可立即开工)

**Status:** done

- [x] `mergeSystemPrompt` 不再向 `systemPrompt` 追加 `Current time: ...` 与 `Conversation timeline:`；无论是否开启 `getCurrentTime`，系统提示词均不包含每轮变化的现实时间与时间线。
- [x] 时间与时间线块改为通过 `option.timeContext` 独立下传各客户端，**不改写**原始 `prompt` / `promptForClaude`（不干扰 `geminiForceToolKeywords` 关键词匹配、不破坏引用图时的空 `prompt` 兜底、主备回退重试时不重复拼接，且不写入任何客户端 `upsertMessage` 或 Redis 持久化历史）；建议抽轻量纯函数模块统一构建时间块与副本拼接，避免 4 家客户端重复逻辑。
- [x] Gemini 开启**回复通道协议**且开启 `getCurrentTime` 时，`CustomGoogleGeminiClient` 将 `option.timeContext` 与 `contextInjection` 同口径透传至 `projectReplyChannelContents` 全部 3 处 `makeSyncPair`（空历史、首轮、多轮），以独立字段 `time_context` 写入末尾同步节点 `content`（与 `context_injection` 并列共存、不写入首轮**静态基线** `init_world`），确保跨轮请求的前缀基座逐字节一致。
- [x] 4 类非回复通道协议路径（普通 Gemini 含回复通道旁路、Claude、Chat API、Responses API）在开启 `getCurrentTime` 时，由各自本地客户端在构造出站请求体阶段克隆副本，定位当轮**最后一条普通用户消息**（跳过 `functionResponse` / `tool_result` / `function_call_output`；若无普通用户消息如 `responsesStore === true` 的工具回调轮则安全跳过），兼容纯文本与多模态内容数组并临时附加 `option.timeContext`；严禁原地修改共享数组（如 `statelessToolInput`、`currentMessages`），历史存储与 Redis 均只保留原始用户消息。
- [x] 关闭 `getCurrentTime` 时，上述任何路径均不注入时间与时间线块；落地后顺手更新 `GLOSSARY.md`「静态基线」条目以注明现实时间与时间线亦走末尾同步节点。
- [x] 配套单元测试覆盖：① **回复通道协议**（空历史/首轮/多轮下**静态基线**不含时间、末尾同步节点 `time_context` 与 `context_injection` 独立共存、跨轮与工具回调轮前缀稳定）；② **全部 4 类非回复通道协议**（普通 Gemini / Claude / Chat API / Responses API 逐一验证系统提示词不含时间、出站请求末尾普通用户消息含时间、多模态数组与工具回调第 2 轮不误插且不重复拼接、持久化历史不含时间）；③ 关键词强制工具匹配、空 `prompt` 引用图兜底与 `runProviderFallback` 主备重试不重复拼接；且全仓 `npm run check` 通过。

## Comments

- 实现与测试对应：
  - 新增 `utils/timeContext.js`（`buildTimeContext` 与 4 协议非破坏性副本拼接函数，共享 `appendToLastMatchingMessage` 骨架）。
  - `model/core.js`：从 `mergeSystemPrompt` 剥离 `getCurrentTime` 拼接，改为按轮（在 `opt.prepared` 上缓存）构造 `timeContext` 并独立透传至 4 家客户端 `option.timeContext` / `sendOptions.timeContext`。
  - `utils/geminiReplyChannel.js` 与 `client/CustomGoogleGeminiClient.js`：回复通道协议 3 处 `makeSyncPair` 新增独立 `time_context` 字段；非回复通道 Gemini、Claude（`client/ClaudeAPIClient.js`）、Chat API（`utils/openai/chatgpt-api.js`）与 Responses API（`utils/openai/responses-api.js`）均在出站请求体克隆副本上拼接时间块，跳过工具返回块且不污染历史。
  - `GLOSSARY.md` 已更新「静态基线」条目；`test/timeContextTailSink.test.mjs` 完整覆盖上述全部 6 项场景并接入 `package.json` `test:providers`，`test/providerContext.test.mjs` 同步更新默认开启 `getCurrentTime` 时的出站用户消息预期。
- 双轴审查结论：首轮 Standards 轴硬违规 0 处（按建议抽离 `appendToLastMatchingMessage` 公共骨架并消除多模态内容数组双重 `structuredClone`）；首轮 Spec 轴生产代码零缺陷，但指出了 `test/timeContextTailSink.test.mjs` 中 2 处测试断言问题（`system_instruction` 字段名大小写与关键词强制工具未实测 `toolConfig.functionCallingConfig.mode`），已全部修复并复测通过，并由紧随的全局双轴终审一并复核确认。
