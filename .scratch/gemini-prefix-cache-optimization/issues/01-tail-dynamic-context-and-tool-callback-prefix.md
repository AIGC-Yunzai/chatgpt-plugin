# 01: 尾部动态上下文统一下沉与移除普通 Gemini 工具回调 system 头拼接

**What to build:** 清除 Gemini 渠道 `systemInstruction`（与**静态基线**）中的全部每轮动态抖动源：移除普通 Gemini 工具回调轮对 `system` 头部的提示词拼接，并将群聊记录与群信息（`enableGroupContext`，保持每轮实时拉取）、自主回复提示、**引用图**失败提示以及普通 Gemini 的**上下文注入**，与现实时间/对话时间线统一收口为本轮**尾部动态上下文**（由客户端按是否启用**回复通道协议**统一落位，绝不因协议旁路或主备切换丢段），让私聊、群聊与工具回调轮都能稳定命中前缀缓存。

**Blocked by:** None (可立即开工)

**Status:** done

- [x] 移除普通 Gemini 工具回调轮向 `responseOpt.system` 头部拼接提示词的逻辑，收尾完全依赖既有最大**工具轮次**到达时设置 `toolMode = 'NONE'` 的硬闸；工具回调轮出站 `systemInstruction` 与首轮完全一致（字节级不变）
- [x] `model/core.js` 的 Gemini 分支不再按 `shouldUseGeminiReplyChannel` 分叉组装 `system` 与注入，统一将**静态基线**（含群内稳定的 `[name]` 替换）留在 `option.system`，并将 5 类每轮动态内容作为结构化字段传给客户端（同时对 `getGroupHistoryContext` 保留异常 `try/catch` 与 `raw_message` 判空保护，并在单轮 `prepared` 内可防主备重拉，绝不跨轮冻结，确保群友刚发未引用图片后立刻追问零延迟可见）
- [x] 客户端层按严格固定顺序组装本轮**尾部动态上下文**（非空段以双换行分隔）：
  1. 群聊记录与群信息（`enableGroupContext` 且 `e.isGroup`）
  2. **上下文注入**
  3. 自主回复提示（`appendGroupAutoReplyPrompt`）
  4. **引用图**失败提示（`quotedFailed`）
  5. 现实时间与对话时间线（既有 `timeContext`）
- [x] 双轨落位与协议兼容契约（彻底消除旁路与主备开↔关混用丢段）：
  - **回复通道协议**生效时：末尾同步节点保留既有 `context_injection` 与 `time_context` 字段不破坏既有单测，新增单一固定字段 `tail_context` 承载「群聊记录与群信息 + 自主回复提示 + 引用图失败提示」
  - 普通 Gemini 或**回复通道协议**被旁路（`disableTools` / `search` / `codeExecution`）时：将全部 5 段合并附加到出站最后一条普通 `user` 消息（跳过 `functionResponse` 轮）尾部，且在 `ADR-0010` 的 `turnParts` 回放**之后**作用于出站副本，绝不修改 `turnParts`、不破坏 `inline_data`、不写入 Redis 历史，多轮**工具调用**递归期间不重复叠加也不丢失
- [x] 范围边界：仅修改 Gemini 渠道（普通 Gemini 与**回复通道协议**）；不改动 OpenAI Chat / Responses / Claude 渠道的 `system` 与**上下文注入**拼接方式；不改变显式开启 `isReplacePromptForSenderMsg` 时的模板替换语义
- [x] 同步更新 `test/groupReplyCore.test.mjs` 中仍断言 Gemini `options.system` 含动态文本的既有测试，并补齐双轨（含协议旁路、主备协议开↔关切换、多轮工具回调、空文本带图）验收测试，确保 `npm run check` 全绿

## Comments

- **实现与验收覆盖**：
  - `client/CustomGoogleGeminiClient.js`：移除普通 Gemini 工具回调轮 `responseOpt.system` 头部拼接；在 `ADR-0010` `turnParts` 回放后按 5 段固定顺序组装**尾部动态上下文**并双轨落位（协议生效走 `tail_context` + `context_injection` + `time_context`，普通/旁路走 `appendTimeContextToGeminiContents`）。
  - `utils/geminiReplyChannel.js`：`makeSyncPair` / `projectReplyChannelContents` 新增 `tail_context` 字段并兼容既有 `context_injection` / `time_context`。
  - `utils/quotedImage.js`：导出 `QUOTED_IMAGE_FAILURE_HINT`。
  - `model/core.js`：Gemini 分支去除 `shouldUseGeminiReplyChannel` 分叉，`[name]` 留在**静态基线**，5 类动态段结构化透传，群记录加 `try/catch`、`raw_message` 判空与单轮 `prepared.geminiGroupChats` 防主备重拉。
  - 验收用例：`test/timeContextTailSink.test.mjs` 新增 3 条票 01 验收测试，并同步更新 `test/groupReplyCore.test.mjs` 与 `test/providerContextInjection.test.mjs`。
- **双轴审查与收敛**：
  - Standards 审查：指出 `model/core.js` 新增 `logger.warn` 缺 `[ChatGPT]` 前缀（已修）及 `getGroupHistoryContext` 重复表达式（已局部收口）；其余无硬违规。
  - Spec 审查：零阻塞，全部 6 项验收标准通过。微调不涉及控制流改动，按收敛原则跳过次轮复核，复测通过。
