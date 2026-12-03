# 03: 历史 25% 水位线分批裁剪、多 Key 粘性哈希与缓存诊断日志

**What to build:** 补齐最后三项前缀缓存稳定化与观测能力：将历史触顶裁剪从每轮头部滑窗改为 25% 水位线分批裁剪、将插件侧多 Gemini Key 选取从随机改为按会话键确定性哈希选主 Key，并在 `debug` 模式下输出最终出站载荷的前缀短哈希与 Key 索引以便快速定位缓存未命中原因。

**Blocked by:** 01: 尾部动态上下文统一下沉与移除普通 Gemini 工具回调 system 头拼接

**Status:** done

- [x] 抽取共用纯函数计算 25% 批裁目标（统一奇数向下取偶口径，防止 `trimConversation` 与 `normalizeGeminiHistory` 口径不一致或单轮双重裁剪）：
  - 主对话历史回写（`apps/chat.js` 调 `trimConversation` 写回 Redis）：当配置了非 0 的历史条数上限且 `messages.length` 超过上限，或触发字符预算上限时，一次性裁掉最早的 `max(2, floor(messages.length * 0.25 / 2) * 2)` 条（若单批裁剪后仍超上限则继续按完整轮次裁至满足上限），持久化回写 Redis 后下一轮增长不会立刻再触顶
  - Gemini 内存归一化（`normalizeGeminiHistory`）：复用同一批裁口径并严格保持 Gemini **工具调用**与**工具返回**成对完整、且首条消息角色为 `user`
  - 当历史条数上限为 `0` 且未触发预算上限时，不执行任何裁剪
- [x] 插件侧多 Gemini Key 会话粘性哈希与完整透传链路：
  - `providerConfig` 提供确定性选号方法（如 `pickGeminiKey(sessionKey, retryOffset = 0)` 返回 `{ key, index, total }`），按 `index = (hash(sessionKey) + retryOffset) % keys.length` 选号；同时保留无参 `getGeminiKey` 随机回退兼容非对话调用方
  - `runProviderFallback`（`utils/providerFallback.js`）将尝试序号 `i` 传入 `execute(attempts[i], state, i)`；`apps/chat.js` 将当前会话 Redis 键 `providerConversationKey(profile, scope)` 作为 `sessionKey` 传入 `model/core.js`，经 `pickGeminiKey(sessionKey, attemptIndex)` 选出 `{ key, index, total }` 并透传给 `CustomGoogleGeminiClient`
- [x] 增强缓存诊断日志（仅 `Boolean(this.debug ?? Config.debug)` 为真时生效）：
  - 在 `CustomGoogleGeminiClient` 最终出站 `body` 定型后（含**回复通道协议**投影之后、`fetch` 发出之前），计算 `body.tools`、`body.system_instruction`、`body.contents[0]` 的 8 位 SHA-256 短哈希（某段为空时占位 `-`），并与当前选中 Key 索引（如 `keyIdx=0/3`）合并打印到现有 `cachedContentTokenCount` 日志行
  - 严禁打印明文内容或完整 API Key；关闭 `debug` 时不计算哈希、不额外刷屏
- [x] 验收测试覆盖：条数上限与预算上限的 25% 分批裁剪（含回写后下轮不重裁、单轮不双重裁减及 Gemini **工具调用**/**工具返回**成对保护）；多 Key 同 `sessionKey` 确定性一致、`attemptIndex` 重试偏移切换与无 `sessionKey` 回退；`debug` 开关下基于最终出站 `body` 的短哈希与 `keyIdx` 输出（含空字段 `-` 占位）；`npm run check` 全绿

## Comments

- **实现与验收覆盖**：
  - `utils/providerFallback.js`：导出 `normalizeHistoryLimit`、`computeBatchDropSize`、`computeBatchEvictionDropCount` 共用 25% 批裁纯函数（奇数向下取偶）；`trimConversation` 统一用于条数与预算裁剪；`runProviderFallback` 透传尝试序号 `i` 至 `execute(attempts[i], state, i)`。
  - `utils/providers.js`：`providerConfig` 新增 `pickGeminiKey(sessionKey, retryOffset = 0)` 返回 `{ key, index, total }`（SHA-256 确定性选号 + 无 `sessionKey` 随机回退），保留 `getGeminiKey`。
  - `apps/chat.js`、`model/core.js`：`apps/chat.js` 透传 `sessionKey: key`，`model/core.js` 接收 `attemptIndex` 并调用 `Config.pickGeminiKey(opt.sessionKey, opt.attemptIndex ?? 0)` 传给 `CustomGoogleGeminiClient`。
  - `client/CustomGoogleGeminiClient.js`：复用 `normalizeHistoryLimit` 与 `computeBatchEvictionDropCount`；最终出站 `body` 定型后按 `Boolean(this.debug ?? Config.debug)` 门控计算 8 位 SHA-256 短哈希（空段占位 `-`）与 `keyIdx` 并合并打印到 `cachedContentTokenCount` 日志行。
  - 验收用例：`test/providerFallback.test.mjs`、`test/providerClients.test.mjs` 新增 5 条验收测试，`test/groupReplyChat.test.mjs` 同步更新 50 条上限 25% 批裁与 `sessionKey` 透传断言，`npm.cmd run check` 全绿。
- **双轴审查与收敛**：
  - Standards 审查：指出 `model/core.js` 中 `opt.attemptIndex || 0` 应改为 `opt.attemptIndex ?? 0`（已修）；其余无硬违规。
  - Spec 审查：零阻塞。微调不涉及控制流改动，按收敛原则跳过次轮复核，复测通过。
