# 规划对话导出：提供商账号绑定与现实时间缓存保活

> 导出日期：2026-12-01  
> 对应规格：`.scratch/provider-bot-binding/spec.md`  
> 前置调研：前期适配器与提供商路由源码调研

---

## 一、背景与原始需求

1. 用户在同一套 `TRSS-Yunzai-NapC` 宿主下同时挂载了 QQ 官方机器人（`qq-official-bot-plugin`，`adapter.id = 'QQBot'`，`self_id = <Bot QQ号>`）与 Web 端适配器（`sf-web-trss`，`adapter.id = 'sf-web-adapter'`，`self_id = 'web_adapter'`）。
2. 用户希望 QQ 端继续使用「星璃」人设与对应工具配置，同时让 `sf-web-trss` 端使用「凡人修仙传」沙盒 RPG 设定（以及独立的 `geminiEnableMcp` / `geminiReplyChannelMode`），并能随时按需让 QQ 和 Web 同时用星璃或分开使用。
3. 用户提供了实测完整请求体日志 `temp/cankaoproject/一次完整对话请求体.txt`：本次请求 `promptTokenCount = 48561`，响应中无 `cachedContentTokenCount`（0 缓存命中）。逐段体检证实：`system_instruction`、40 个 `tools` 声明、`contents[0..1]`、35,668 字的星璃设定主体、48 轮历史以及已下沉至末尾 `contents[102]` 的 `[Ombre Brain - 记忆浮现]` 均未破坏前缀，唯一打穿前缀缓存的真凶是 `model/core.js` 中 `mergeSystemPrompt` 拼入 `systemPrompt` 末尾的 `Current time` 与 `Conversation timeline`。

---

## 二、用户拍板的核心决策与边界

1. **交互形态**：直接放在 4 类模型提供商（Chat API / Responses API / Claude / Gemini）的锅巴 `GSubForm` 条目内，每条提供一个「绑定 Bot 账号」多选框（`Select`，`mode: 'tags'`），复用 `Bot.uin` **账号候选**口径（遵守 `docs/adr/0014-bot-account-candidates-from-uin.md`，不遍历 `Bot.bots` 键），保留离线已保存账号。
2. **互斥与回落规则**：同一 Bot 账号不能同时绑定到多个条目，在 `normalizeProviders` 跨 4 类全局查重并阻断保存；未绑定任何条目的账号自动回落全局 `defaultProviderId`。
3. **上下文保留核实**：已实证修改非连接字段（含新增的 `bindBotIds`）不改变 `connectionVersion(row)`（仅哈希 `[type, URL, Key, Model]`），全仓无改配置触发 `redis.del` 的逻辑；在「凡人修仙传」与「星璃」之间来回迁移 `web_adapter` 并保存锅巴，两边 Redis 历史完好保留。
4. **失败回退兼容**：命中绑定条目（非全局默认）时，仅在全局 `fallbackProviderId` 与当前主条目「同协议且不同 ID」时启用回退，跨协议或同 ID 时安全跳过回退不抛错。
5. **会话指令全适配与特例边界**：
   - 5 处按账号隔离适配：`#chatgpt清除前x条对话`（用户特别点名）、`#结束对话`、`#chatgpt对话列表`、`#chatgpt加入对话`、`#chatgpt(导出)聊天记录`。
   - **明确保持不变**：用户拍板 `#结束全部对话` 保持清空全部提供商的既有范围不变；`#chatgpt切换` 与 `#chatgpt使用设定` 保持仅操作全局默认提供商。
6. **5 处非指令 `'current'` 链路跟随**：定时/循环任务、记忆 LLM 召回（`memoryRecallProvider === 'current'`）、群聊自主回复判断（`groupReply.provider === 'current'`）、Markdown 尾部模型名、回复建议，全部跟随当前账号命中的提供商；无用户事件的后台每日记忆提炼与压缩保持走全局默认。
7. **现实时间下沉保缓存**：`Current time` 与 `Conversation timeline` 从 `mergeSystemPrompt` 移出；Gemini **回复通道协议**下沉至末尾同步节点（不进首轮**静态基线**）；其他协议附加至当轮发包用户消息尾部且不落盘 Redis 历史。
8. **同步完成的外围项**：`GLOSSARY.md` 已新增「提供商账号绑定」并更新「账号候选」；`temp/cankaoproject/凡人修仙传-韩立沙盒RPG.md` 已按 `sf-web-trss-web` 的 GFM 表格与 `<details><summary>` 渲染能力升级。

---

## 三、明确排除在本次范围外（Out of Scope）

- 不做 `user_id` 级或群号级路由规则（仅按 Bot 账号 `self_id` 绑定）。
- 不为每个提供商条目新增独立 `fallbackProviderId` 字段。
- 不修改外部参考项目（`sf-web-trss`、`sf-web-trss-web`、`qq-official-bot-plugin`、`TRSS-Yunzai-NapC`）。
