# 04: 动态上下文注入下沉至末尾同步节点（保前缀缓存与主备隔离）

Status: ready-for-agent

**What to build:** 在 `model/core.js` 的 Gemini 路径中，开启**回复通道协议**时将当轮拉取到的整份**上下文注入**内容（含 `turn` 与 `session` 条目产出）从静态系统提示中剥离，下沉写入末尾同步节点的**工具返回**载荷中，使未开启群聊上下文时的**静态基线**跨轮保持逐字节一致以维持前缀缓存，并避免主备提供商回退时因共享缓存互相串用。

**Blocked by:** `.scratch/gemini-reply-channel/issues/02-reply-channel-core-loop.md`

## Acceptance Checklist

- [ ] `model/core.js` 进入 Gemini 路径且本次请求实际启用**回复通道协议**（即 `geminiReplyChannel` 开启且未触发 `disableTools` 旁路）时：
  - 基础静态系统提示（**设定文件**/提供商设定、群上下文等）传入客户端作为**静态基线**；
  - `withContextInjection` 拉取到的本轮整份**上下文注入**文本（无论条目 `when` 为 `turn` 还是 `session`，存在且非空时）**不**追加进 `option.system`，而是通过独立选项传给 `CustomGoogleGeminiClient`；
  - 客户端将该文本写入末尾同步节点的 `functionResponse` 载荷中，绝不写入**静态基线**。
- [ ] **主备回退缓存隔离**：当主提供商与备用提供商（`fallbackProviderId`）一个开启**回复通道协议**、一个未开启时，不得因 `resolveTurnSystem` 共享 `prepared.system` 导致另一方错拿或漏掉**上下文注入**内容。
- [ ] **前缀缓存稳定性**：未开启 `enableGroupContext` 的连续两轮对话中，即使每轮**上下文注入**返回不同内容，发往 Gemini 的**静态基线**内容保持逐字节一致。
- [ ] 关闭 `geminiReplyChannel`（或触发旁路）时，保持原有行为不变（**上下文注入**照常追加在 `option.system` 末尾，`docs/adr/0016-context-injection-hooks.md` 完整生效），非 Gemini 提供商不受任何影响。
- [ ] 复用 `Core.sendMessage` 接线测试缝隙（参照 `test/groupReplyCore.test.mjs`）与 `CustomGoogleGeminiClient.sendMessage` 投影测试联合验证：开/关协议下的分流、主备开/关混用回退不串用、以及两轮不同注入下**静态基线**逐字节一致，接入对应 `test:*` 脚本且 `node test/lint.check.mjs` 通过。

## References

- 父规格：`.scratch/gemini-reply-channel/spec.md`
- 架构决策：`docs/adr/0017-reply-channel-projection.md`、`docs/adr/0016-context-injection-hooks.md`
- 术语定义：`GLOSSARY.md`
