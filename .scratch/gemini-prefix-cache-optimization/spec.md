# Gemini 前缀缓存全面优化规格

Status: ready-for-agent

## Problem Statement

即使动态时间已下沉到请求尾部且上游号池已具备会话粘性，`chatgpt-plugin` 在以下 6 类真实场景中仍会频繁击穿 Gemini 隐式前缀缓存，导致数万 token 的**静态基线**与多轮历史反复按全价计费：

1. 普通 Gemini 触发**工具调用**后，回调轮会在 `systemInstruction` 第 1 字节前拼接提示词，导致工具回调轮 100% 缓存失配。
2. 群聊开启 `enableGroupContext`、触发自主回复、发生**引用图**下载失败，或普通 Gemini 启用**上下文注入**时，这些每轮变化的内容仍被直接拼进 `systemInstruction`，每轮击穿整份**静态基线**。
3. 插件侧配置多个 Gemini API Key 时每次请求随机抽 Key，跨 Project 时将缓存命中率稀释至 `1/N`。
4. 开启「群组消息合并」（`groupMerge: true`）的群聊中，主人与普通群友交替发言会因**提问者闸**在注册层动态增删沙箱与群管工具，而 Gemini 4 中 `tools` 排在 `systemInstruction` 之前，一次抖动即击穿整群共享的**静态基线**与历史缓存。
5. 配置了非 0 的对话历史条数上限（或触发预算裁剪）后，每轮头部逐轮左移 1 轮（`slice(2)`），导致历史前缀每轮全量失配。
6. 发生意外缓存未命中时，现有日志仅打印 `cachedContentTokenCount` 与命中率，缺乏前缀短指纹与选中 Key 索引，难以快速定位究竟是 `tools`、`systemInstruction` 还是首轮 `contents` 发生了变化。

## Solution

在不改变角色设定语义与权限安全边界的前提下，系统性清除上述 6 个前缀抖动源并补齐可观测性：

1. **移除普通 Gemini 工具回调的 `system` 头部拼接**：工具回调轮不再改写 `systemInstruction`，完全复用既有的最大**工具轮次**上限与 `toolMode = 'NONE'` 收尾机制。
2. **动态段统一下沉至尾部动态上下文**：将群聊记录与群信息（`enableGroupContext`）、自主回复提示、**引用图**失败提示以及普通 Gemini 的**上下文注入**，复用既有的出站副本尾部拼接机制，与现实时间/对话时间线统一收口为本轮**尾部动态上下文**（**回复通道协议**写入末尾同步节点，普通 Gemini 附加到出站最后一条普通用户消息尾部，绝不写入 Redis 历史）。
3. **插件侧多 Key 会话粘性哈希**：将多 Key 选取由随机改为按会话键确定性哈希选主 Key（无会话键时保持随机），仅在重试偏移时切换下一个 Key。
4. **合并群固定 `tools` 声明列表**：仅在开启「群组消息合并」的群聊中，将主人独占沙箱与 `KickOut`/`HandleMsg` 的**提问者闸**后移至**工具内自查**（执行层拦截），保证群内 `tools` 声明列表跨发言人恒定不变；非合并群与私聊保持原有注册层过滤。
5. **历史裁剪改水位线分批裁剪**：触达历史条数或预算上限时，一次性裁掉最早的 25%（向下取偶数、至少 2 条，且在 Gemini 侧保持**工具调用**与**工具返回**成对完整），避免每轮滑窗左移。
6. **增强缓存诊断日志**：在 `debug` 模式下随 `cachedContentTokenCount` 一并输出 `tools`、`systemInstruction`、`contents[0]` 的 8 位短哈希及选中 Key 索引。

## User Stories

1. 作为普通 Gemini 用户，我希望触发**工具调用**后的回调轮不再改写 `systemInstruction` 开头，以便工具回调轮也能命中前缀缓存并支持多轮工具串联。
2. 作为群聊用户，我希望开启 `enableGroupContext`、触发自主回复或**引用图**拉取失败时，这些临时信息都下沉到**尾部动态上下文**而不污染**静态基线**，以便群聊长人设也能稳定吃满缓存。
3. 作为普通 Gemini 的**上下文注入**用户，我希望**上下文注入**内容与**回复通道协议**一样下沉到**尾部动态上下文**且不落库历史，以便开启注入后不再每轮击穿缓存。
4. 作为配置了多个 Gemini Key 的维护者，我希望同一会话优先固定打到同一个 Key，仅在失败重试时偏移到下一个 Key，以便多 Key 配置不稀释同 Project 缓存命中率。
5. 作为开启「群组消息合并」（`groupMerge: true`）的群主/维护者，我希望主人和普通群友交替发言时 `tools` 声明列表保持恒定，且普通群友调用受限工具仍被**工具内自查**拒绝，以便兼顾权限安全与整群共享缓存稳定。
6. 作为关闭「群组消息合并」的群聊或私聊用户，我希望保持原有注册层工具过滤不变，不向普通用户暴露主人专属工具声明。
7. 作为配置了历史条数上限或预算裁剪的用户，我希望历史触顶时按 25% 分批裁剪并保持**工具调用**/**工具返回**成对完整，以便裁剪后的连续多轮重新命中历史前缀缓存。
8. 作为排障维护者，我希望开启 `debug` 日志后，每轮缓存日志同时打印 `tools` / `system` / `contents[0]` 的 8 位短哈希与 Key 索引，以便快速判断缓存未命中的精确来源。

## Implementation Decisions

- **术语与 ADR 约束**：严格遵循 `GLOSSARY.md`（**静态基线**、**尾部动态上下文**、**上下文注入**、**回复通道协议**、**Bot 闸**、**提问者闸**、**工具内自查**、**工具调用**、**工具返回**、**工具轮次**）与 `docs/adr/0018-gemini-prefix-cache-stability.md`。
- **尾部动态上下文统一拼装**：
  - 将群聊记录与群信息（群名、群号、Bot 群昵称、提问者提示与最近群聊记录）、**上下文注入**、自主回复提示、**引用图**失败提示、现实时间与对话时间线按固定顺序组装为本轮**尾部动态上下文**（各段非空时以双换行分隔）；群聊内 `[name]` 占位符替换因同群稳定，继续留在**静态基线**中。
  - **回复通道协议**开启时，统一写入末尾同步节点；普通 Gemini 时，复用非破坏性出站副本逻辑附加到最后一条普通 `user` 消息（跳过 `functionResponse` 轮）尾部，绝不写入持久化会话历史，也绝不在多轮工具回调中重复拼接。
- **普通 Gemini 工具回调**：
  - 删除向 `responseOpt.system` 头部拼接提示词的逻辑；保留既有最大**工具轮次**到达时设置 `toolMode = 'NONE'` 的硬闸。
- **多 Key 粘性哈希**：
  - 提供商配置视图支持按会话键（与可选重试偏移量 `retryOffset`）确定性选择 Gemini Key：`index = (hash(sessionKey) + retryOffset) % keys.length`；未传会话键时保持原有随机逻辑以兼容非对话调用方。
- **合并群固定工具声明与工具内自查**：
  - 仅在 `e.isGroup && groupMerge` 为真时，工具收集层跳过主人独占沙箱（本地/远程/Vercel 沙箱）与群管 `masterOnlyKeys`（`KickOut`/`HandleMsg`）的**提问者闸**过滤（**Bot 闸**仍保留在注册层）。
  - 确保上述每一项被延后过滤的工具在其执行入口具备**工具内自查**（校验 `e.isMaster` 或群管理员/群主身份），普通群友调用时返回明确的权限不足文本且不产生副作用。
  - 非合并群（`groupMerge: false`）与私聊行为完全不变。
- **水位线分批裁剪**：
  - 历史裁剪函数在触达条数上限或字符预算上限时，不再每轮只移除 2 条，而是计算批裁剪目标（一次性移除最早的 `max(2, floor(length * 0.25 / 2) * 2)` 条，并持续裁剪直至满足预算上限），且 Gemini 侧保留既有的**工具调用**/**工具返回**边界对齐与首条必须为 `user` 的归一化规则。
  - 当历史条数设为 `0` 且未触发预算上限时，不执行任何裁剪。
- **缓存诊断日志**：
  - 仅在 `debug` 开启时计算并打印 `tools`、`systemInstruction`、`contents[0]` 的 8 位 SHA-256 短哈希以及当前使用的 Key 索引（如 `keyIdx=0/3`），与现有 `cachedContentTokenCount` 日志合并为单行输出，不打印明文内容或密钥。

## Testing Decisions

好测试只验证外部可观察行为（出站请求载荷、工具声明列表、工具执行拒绝结果、裁剪后的历史序列、Key 选取确定性与 debug 日志字段），不绑定内部私有实现。

- **核心测试入口（复用既有测试先例）**：
  - 出站请求与尾部动态上下文（参考 `test/timeContextTailSink.test.mjs`、`test/geminiReplyChannel.test.mjs`、`test/providerContextInjection.test.mjs`）：验证群聊记录、自主回复提示、**引用图**失败提示与普通 Gemini **上下文注入**均不再出现在 `systemInstruction` 中，而是出现在出站末尾（同步节点或最后一条普通 `user` 消息）且不落库；验证普通 Gemini 工具回调轮 `systemInstruction` 字节级不变。
  - 合并群工具声明与自查（参考 `test/toolContextAudit.mjs`、`test/groupReplyCore.test.mjs`）：验证 `groupMerge: true` 下主人与普通群友拿到的 `tools` 声明列表完全一致，且普通群友调用受限沙箱/群管工具会被执行层拒绝；验证 `groupMerge: false` 与私聊仍按原规则过滤。
  - 历史分批裁剪与多 Key 粘性（参考 `test/providerFallback.test.mjs`、`test/providerClients.test.mjs`）：验证触顶一次裁掉约 25% 且不截断 `functionCall`/`functionResponse` 成对轮次，裁后下轮不再触发裁剪；验证同会话键多次取 Key 稳定一致、`retryOffset` 偏移切号。
  - 缓存诊断日志：验证 `debug` 开启时输出 8 位短哈希与 Key 索引、关闭时不额外刷屏。
- **验证门禁**：`npm run check` 全量通过。

## Out of Scope

- 不接入 Vertex AI / Gemini 显式缓存（`cachedContents`）API（Gemini 4 已移除）。
- 不改动其他非 Gemini 渠道（OpenAI Chat / Responses / Claude）的 `contextInjection` 或工具回调策略（除共用 `trimConversation` 受益于水位线分批裁剪，以及共用 `collectTools` 在 `groupMerge: true` 群聊中同步享受固定工具声明与**工具内自查**外）。
- 不改动 `temp/cankaoproject/gemini-gongyi` 号池代码（已独立规格化并完成改造）。
- 不新增锅巴配置项（分批裁剪比例 25% 与合并群固定工具行为均按合理默认生效，保持配置面简洁）。

## Further Notes

- 已实读源码确认：`collectTools` 产出的 `systemAddition` 仅被 Claude / Responses / OpenAI 渠道消费，Gemini 渠道未消费，故不构成 Gemini 前缀污染源。
- 若用户显式开启了 `isReplacePromptForSenderMsg` 模板变量替换（`_sender_*_`/`_time_`），属用户主动开启的文本替换行为，本次不改变其语义。
