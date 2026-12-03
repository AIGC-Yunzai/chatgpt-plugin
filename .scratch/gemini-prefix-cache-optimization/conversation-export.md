# 对话导出：Gemini 前缀缓存全面优化规划

> 导出日期：2026-12-02  
> 关联文档：`.scratch/gemini-prefix-cache-optimization/spec.md`、`docs/adr/0018-gemini-prefix-cache-stability.md`、`GLOSSARY.md`

## 1. 背景与前期审计事实

- 前置工作已完成：动态时间 `Current time` 已下沉到请求尾部（`utils/timeContext.js`），上游号池 `temp/cankaoproject/gemini-gongyi` 已完成基于前缀指纹的粘性路由与分级冷却改造。
- 对照前期 Gemini 缓存审计与 Gemini 官方 Context Caching 规范（序列化顺序 `thinking_config → tools → system_instruction → contents`），`chatgpt-plugin` 仍余 6 项影响前缀缓存命中率的问题：
  1. 普通 Gemini 工具回调在 `client/CustomGoogleGeminiClient.js:708-715` 往 `responseOpt.system` 开头硬拼提示词，导致回调轮 100% 失配。
  2. 群聊 `enableGroupContext`、自主回复提示 `appendGroupAutoReplyPrompt`、引用图失败提示 `quotedFailed` 及普通 Gemini `contextInjection` 仍拼入 `option.system`（`model/core.js:479-499, 519-525`）。
  3. 插件侧多 Gemini Key 在 `utils/providers.js:36-39` 使用 `Math.random()` 随机抽取。
  4. `groupMerge: true` 群聊中，`model/core.js:1149-1151, 1201-1210` 按提问者身份（**提问者闸**）动态增删沙箱与 `KickOut`/`HandleMsg` 工具，换人发言会抖动 `tools` 列表。
  5. `utils/providerFallback.js:44-54` 与 `client/CustomGoogleGeminiClient.js:795-810` 历史达上限后每轮头部 `slice(2)` 左移，导致历史前缀每轮失配。
  6. `client/CustomGoogleGeminiClient.js:421-445` 缺少 `tools` / `system` / `contents[0]` 短哈希与 Key 索引诊断字段。
- 额外核实结果：
  - `collectTools` 返回的 `systemAddition`（含每轮变化的 `message_id`）仅被 Claude / Responses / OpenAI 分支消费，Gemini 分支（`model/core.js:470-474`）并未消费，因此不构成 Gemini 缓存污染源。
  - `KickOutTool.js` 已有执行层自查；`LocalSandboxTool`、`RemoteSandboxTool`、`VercelSandboxTool` 与 `HandleMsgTool` 需在票 02 中补齐**工具内自查**。

## 2. 用户拍板决策

1. **范围**：全部 6 项优化一起实施。
2. **动态段下沉（Q1）**：采用方案 A——群聊记录与群信息、普通 Gemini **上下文注入**、自主回复提示、**引用图**失败提示与时间上下文统一收口为本轮**尾部动态上下文**（回复通道走末尾同步节点，普通 Gemini 拼到出站最后一条普通 `user` 消息尾部，不落库 Redis）；群聊 `[name]` 替换留在**静态基线**。
3. **群消息及时性红线（用户重点强调）**：用户曾因群消息延迟问题回退过旧 commit（场景：群友发了一张图，未引用该图直接追问「你帮我看看图里是什么」）。因此**绝不冻结或延迟刷新群聊记录**——每轮仍实时调用 `getGroupHistoryContext` 拉取最新群聊记录，仅将其位置从 `systemInstruction` 挪至请求尾部（紧邻当前提问，及时性不变且注意力更集中）。
4. **普通 Gemini 工具回调（Q2）**：采用方案 A——直接移除 `system` 头部拼接，依赖既有的最大**工具轮次**上限与 `toolMode = 'NONE'` 硬闸兜底。
5. **合并群固定工具列表（Q3）**：采用方案 A——仅在开启「群组消息合并」（`groupMerge: true`）的群聊中将主人独占沙箱与 `KickOut`/`HandleMsg` 的**提问者闸**后移至**工具内自查**；非合并群与私聊保持原有注册层过滤。
6. **分批裁剪、多 Key 粘性与诊断日志（Q4）**：触顶一次性裁掉最早 25%（向下取偶数、至少 2 条，Gemini 保持工具调用/返回成对完整）；多 Key 按会话键确定性哈希选主 Key（重试偏移切换）；`debug` 模式下同行打印 `tools`/`system`/`contents[0]` 8 位短哈希与 Key 索引。
7. **不做的事**：不接显式缓存（`cachedContents`）；不新增锅巴配置项；不改动非 Gemini 渠道的 `contextInjection` 或工具回调策略。

## 3. 拆票与依赖结构

- `01-tail-dynamic-context-and-tool-callback-prefix.md`（无前置依赖）
- `02-group-merge-fixed-tools-and-self-check.md`（无前置依赖，可与 01 并行）
- `03-chunk-history-eviction-sticky-key-and-cache-diag.md`（Blocked by `01`）
