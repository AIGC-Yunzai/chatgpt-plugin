# 对话导出：对话输入控制上提与全渠道上下文预算统一

> 导出日期：2026-12-03  
> 关联规格：`.scratch/dialogue-input-control-and-context-budget/spec.md`

## 背景与起因

1. 社区/协作者反馈（小呆毛）指出锅巴「对话」页应具备工作流形态：
   - 底层 4 类提供商弹窗（Chat API / Responses API / Claude / Gemini）属于模型核心配置，只应放模型连接与生成参数；
   - 「绑定 Bot 账号」「启用上下文注入」「启用 MCP」属于请求进入模型前的输入控制，应从 4 类提供商弹窗挪到「对话 通用设置」（紧邻「默认使用的模型提供商」「失败回退模型提供商」），并支持 4 种接口独立配置。
2. 用户进一步指出「全局」页的「按上下文预算自动裁剪历史」（`enableHistoryBudgetTrim`）按钮也不再需要，经查阅前期历史裁剪源码调研与 `utils/providerFallback.js` 确认：当时新增该按钮的根因正是 Gemini / Claude 缺少「模型总上下文Token数」导致 `trimConversation` 恒回落到 `128000 - 65536 = 62464`（约 12.5 万字符）硬上限。

## 实测与代码库核查事实

- 当前锅巴 7 个标签页：`全局`、`对话`、`语音`、`智能模式`、`主动触发`、`小功能`、`杂项`。
- 当前 4 类提供商条目中：
  - `bindBotIds`、`enableContextInjection` 存在于全部 4 类；
  - `geminiEnableMcp` 仅存在于 Gemini 条目；
  - `maxModelTokens`（Chat API）与 `responsesMaxModelTokens`（Responses API）默认均为 `128000`，对应最大回复 Token 默认均为 `65536`；
  - Claude（`claudeApiMaxToken` 默认 `65536`）与 Gemini（`geminiMaxOutputTokens` 默认 `65536`）均缺少「模型总上下文Token数」字段。
- 用户实际使用场景（截图佐证）：同一 Gemini 接口下存在两条差异化条目——「默认」未绑特定 Bot、开启上下文注入与 MCP；「凡人修仙传」绑定 `web_adapter`、关闭上下文注入与 MCP。

## 用户拍板决策

1. **输入控制粒度**：采用**按具体提供商条目**配置的「输入控制与 Bot 路由」表（位于「对话 通用设置」），保留同接口多条配置的差异化能力，同时让 4 种接口全支持独立配置 `bindBotIds`、`enableContextInjection` 与 `enableMcp`；用户通过可交互 HTML 原型确认满意该形态。
2. **存量自动迁移**：自动无损迁移旧配置中写在各提供商条目里的 `bindBotIds`、`enableContextInjection`、`geminiEnableMcp` 至新表。
3. **上下文预算统一**：移除全局 `enableHistoryBudgetTrim` 开关；为 Claude 与 Gemini 补齐「模型总上下文Token数」，**两者默认值均定为 `128000`（128K）**。
4. **测试缝隙确认**：确认复用 3 个既有公开测试缝隙——① 配置归一化/迁移/锅巴读写；② 事件路由与主对话运行时门控；③ `trimConversation` 历史上下文预算裁剪。
5. **拆票确认**：确认拆为 2 张垂直切片票（`01` 输入控制上提+迁移+全渠道门控 → `02` 补齐 Claude/Gemini 总上下文 Token 数并移除 `enableHistoryBudgetTrim`）。

## 范围边界（Out of Scope）

- 不改动「智能模式」页的 `hookServers` 协议与全局开关位置（遵守 `ADR-0016`）。
- 不新增独立的新锅巴标签页。
- 不引入 BPE/tiktoken 分词器，不改变 `budget * 2` 与 25% 水位线分批裁剪公式（遵守 `ADR-0018`）。
- 不增加按群号/用户号维度的细粒度路由。
