# 对话输入控制上提与全 4 种接口上下文预算统一 规格

Status: ready-for-agent

## Problem Statement

当前锅巴面板的「对话」与「全局」配置存在两处结构性割裂：

1. **模型连接参数与输入控制混杂**：在锅巴「对话」页底部的 4 类模型提供商子表单（Chat API / Responses API / Claude / Gemini）中，每条模型配置既承载底层的连接与生成参数（密钥、反代地址、模型名、温度、设定等），又混入了属于请求入口编排的 3 项输入控制——**提供商账号绑定**（`bindBotIds`）、**上下文注入**开关（`enableContextInjection`）以及仅在 Gemini 条目中存在的 MCP 开关（`geminiEnableMcp`）。
   - 只用于失败回退、图片/视频识别、搜索或辅助判断的模型条目，被迫在卡片里展示 2~3 个无意义的路由与开关字段；
   - Chat API、Responses API 与 Claude 仍缺少独立的条目级 MCP 开关，4 种接口能力不对称。
2. **历史上下文预算缺少 Gemini/Claude 配置，催生冗余全局开关**：由于此前仅 Chat API（`maxModelTokens`）与 Responses API（`responsesMaxModelTokens`）配置了「模型总上下文Token数」，Gemini 与 Claude 缺失该字段，导致 `trimConversation` 在落库前恒回退到 `128000 - 65536 = 62464`（约 12.5 万字符）的硬上限；为绕开这一限制而临时引入的全局开关「按上下文预算自动裁剪历史」（`enableHistoryBudgetTrim`）增加了理解成本，在已引入 25% 水位线分批裁剪后已无保留必要。

## Solution

1. **工作流分层：输入控制与 Bot 路由上提至「对话 通用设置」**
   - 在锅巴「对话 通用设置」区域（紧跟「默认使用的模型提供商」「失败回退模型提供商」）新增「输入控制与 Bot 路由」多条目子表单（`providerInputControls`），采用**按具体提供商条目**配置的粒度：每条规则选定 4 种接口中的任意一条具体模型配置，统一配置其「绑定 Bot 账号」「启用上下文注入」「启用 MCP」。
   - 从下方 4 类提供商子表单中移除这 3 项控制字段，使底层提供商列表成为纯粹的「模型连接与生成参数池」。
   - 保留同接口下多条配置的差异化能力（例如同一 Gemini 接口下，「默认」条目开启上下文注入与 MCP，而绑定 `web_adapter` 的「凡人修仙传」条目关闭两者），同时让全部 4 种接口均支持独立的条目级 MCP 与上下文注入控制。
   - 对存量配置提供自动无损迁移：读取旧配置时，将写在各提供商条目上的非默认 `bindBotIds`、`enableContextInjection` 与 `geminiEnableMcp` 自动归并到 `providerInputControls`，避免升级后现有账号绑定与开关丢失。
2. **全 4 种接口统一「模型总上下文Token数」并移除 `enableHistoryBudgetTrim`**
   - 从锅巴面板与默认配置中彻底移除「按上下文预算自动裁剪历史」（`enableHistoryBudgetTrim`）开关。
   - 为 Claude 与 Gemini 提供商条目补齐「模型总上下文Token数」字段（`claudeMaxModelTokens`、`geminiMaxModelTokens`，默认均为 `128000`），与 Chat API / Responses API 拉齐。
   - `trimConversation` 按当前命中条目的协议读取对应的「模型总上下文Token数 − 回复内容最大Token数」计算字符预算上限，并延续既有的 25% 水位线分批裁剪策略（用户需要超长历史以配合前缀缓存时，直接将对应条目的「模型总上下文Token数」调大至模型官网上限如 `1000000` 即可）。

## User Stories

1. 作为 Bot 主人，我想在锅巴「对话 通用设置」里通过一张「输入控制与 Bot 路由」表统一管理所有接口的账号绑定、上下文注入开关和 MCP 开关，以便按「入口路由 → 输入控制 → 底层模型」的工作流形态清晰配置。
2. 作为 Bot 主人，我想让底下的 4 个提供商弹窗只保留连接与生成参数，以便只做回退或识图的条目不再堆满无用的路由与工具开关。
3. 作为 Bot 主人，我想对同一接口下的不同模型条目（如两条 Gemini 条目）分别配置不同的 Bot 绑定、上下文注入和 MCP 开关，且全部 4 种接口都能独立控制 MCP，以便不同 Bot 或场景互不干扰。
4. 作为已有配置的升级用户，我想升级后原本写在各提供商条目里的 `bindBotIds`、`enableContextInjection` 和 `geminiEnableMcp` 自动迁入「输入控制与 Bot 路由」表，无需手工重填；清空规则保存后也不会被旧字段误复活。
5. 作为 Bot 主人，我想在保存「输入控制与 Bot 路由」表时自动拦截「同一模型条目重复建规则」「同一 Bot 账号绑定到多条规则」和「删除仍被规则引用的模型条目」，以便配置始终一致、不出现歧义路由。
6. 作为 Bot 主人，我想在 Gemini 和 Claude 条目中直接配置「模型总上下文Token数」（默认 `128000`，需要长对话时可按模型官网能力调大如 `1000000`），并移除令人困惑的「按上下文预算自动裁剪历史」全局开关，以便 4 种接口的历史预算口径一致。

## Implementation Decisions

### 1. 输入控制与 Bot 路由表数据结构、归一化与存量迁移

- **顶层配置键**：`providerInputControls`（默认 `[]`），每条规则结构为：
  ```js
  {
    providerId: string,              // 指向 4 类提供商中某条具体配置的 id（必填）
    bindBotIds: string[],            // 绑定的 Bot 账号列表，默认 []，按字符串 trim 过滤空串去重
    enableContextInjection: boolean, // 默认 true（缺省/undefined 严格按 !== false 落为 true）
    enableMcp: boolean               // 默认 true（4 种接口统一生效，缺省/undefined 严格按 !== false 落为 true）
  }
  ```
- **未建规则条目的默认行为**：未出现在 `providerInputControls` 中的模型条目，视作 `bindBotIds: []`、`enableContextInjection: true`、`enableMcp: true`（即不抢占特定 Bot 路由，上下文注入与 MCP 均跟随全局开关）。
- **底层提供商条目瘦身**：
  - 从 4 类提供商条目归一化结果及锅巴子表单中移除 `bindBotIds`、`enableContextInjection`、`geminiEnableMcp`（`PROVIDER_FIELDS.gemini` 移除 `geminiEnableMcp`）。
  - 这些控制字段不参与 `connectionVersion` 哈希计算，修改路由或开关不触发会话历史键变更。
- **存量自动迁移与防复活闭环（幂等）**：
  - 当 `config.providerInputControls === undefined` 时先初始化为 `[]`（不要误触发非数组校验报错）；若显式传入非数组则抛错拦截。
  - 在归一化阶段按固定顺序执行：
    1. 先归一化 4 类提供商条目，并对其上残留的旧控制字段先做清洗（`bindBotIds` 经 `String(id).trim()`、过滤空串、去重），仅收集存在真实非默认控制值（清洗后 `bindBotIds.length > 0`、`enableContextInjection === false` 或 Gemini 条目 `geminiEnableMcp === false`）的旧条目；
    2. 合并迁移至 `providerInputControls`：仅对新表中尚未建有该 `providerId` 规则的条目自动生成规则；若 `providerInputControls` 中已存在该 `providerId` 的规则，以新表为准、不覆盖；
    3. 同步兼容 `migrateProviders`（v0 → v1 迁移路径）：若旧 v0 顶层含 `geminiEnableMcp: false`，迁移阶段须将其转入对应条目或直接写入 `providerInputControls`，避免从 `PROVIDER_FIELDS.gemini` 移除该键后断链丢失；
    4. 归一化输出中，4 类提供商条目彻底剥离 `bindBotIds`、`enableContextInjection`、`geminiEnableMcp`。
  - **持久化防复活**：配置保存链路（含 `Config.commit` 与锅巴 `setConfigData`）必须在全量校验通过后，将已剥离旧三字段的 `modelProviders` 与整数组克隆后的 `providerInputControls` 一并落盘（严禁按下标 merge），确保用户清空规则并保存后，下次加载不会被磁盘残留旧字段复活。
- **保存校验顺序与边界**：
  1. 校验 `providerInputControls` 为数组，每条规则的 `providerId` 非空且指向当前存在的提供商条目（删除仍被 `providerInputControls` 引用的模型条目时同样抛错拦截，与 `defaultProviderId` / `fallbackProviderId` 一致，报错指出对应条目名称）；
  2. 校验 `providerId` 在 `providerInputControls` 内唯一（同一模型条目不能配置多条规则）；
  3. 对 `bindBotIds` 执行统一转字符串 → `trim()` → 过滤空串 → 去重，校验同一 Bot 账号（`self_id`）在所有规则中最多出现一次，冲突时报错指出冲突账号与两个目标提供商标签；
  4. **账号候选**严格遵守 `docs/adr/0014-bot-account-candidates-from-uin.md`：以 `Bot.uin` 为真源，`Bot.bots` 仅降级取昵称与适配器名，并将「**Bot 响应白名单**」与 `providerInputControls` 中当前仍引用的离线账号回填为「（当前未登录）」候选（移除并保存后不再残留）。

### 2. 锅巴面板布局与三点同步

- 遵循 `AGENTS.md` 规范，同步更新 `guoba.support.js` 的 `schemas`、`getConfigData()` 与 `setConfigData()`（数组整体采用用户值并克隆）。
- **「对话 通用设置」区**：紧跟「失败回退模型提供商」之后新增 `providerInputControls` 多条目 `GSubForm`（标签「输入控制与 Bot 路由」），并在 `bottomHelpMessage` 中提示「新增或改名模型提供商后请先保存并刷新页面，再在此处选择」：
  - `providerId`（`Select`，选项覆盖全部 4 类接口的模型条目，必填）；
  - `bindBotIds`（`Select`，`mode: 'tags'`，复用**账号候选**）；
  - `enableContextInjection`（`Switch`，默认 `true`，说明需配合全局「智能模式 → 启用上下文注入」生效，修改后即时生效无需重启）；
  - `enableMcp`（`Switch`，默认 `true`，说明 4 种接口均生效、需配合全局「通用 MCP 协议」与「智能模式」生效，修改后即时生效无需重启）。
- **底层 4 类提供商子表单**：移除「绑定 Bot 账号」「启用上下文注入」「启用 MCP」三项字段；在 Claude 与 Gemini 子表单中各自紧邻最大回复 Token 字段新增「模型总上下文Token数」`InputNumber`（`min: 1024`，默认 `128000`）。
- **「全局」页**：移除「按上下文预算自动裁剪历史」（`enableHistoryBudgetTrim`）开关项。

### 3. 运行时路由与全 4 种接口门控

- **事件路由**：`resolveProviderForEvent(e, source)` 改为从 `source.providerInputControls` 查找 `bindBotIds` 命中 `eventBotId(e)` 的规则，再解析其 `providerId`；仍保持既有优先级（已显式指定的 `e.modelProviderId` > 命中的绑定规则 > 全局 `defaultProviderId`）。
- **请求配置视图投影（锁死字段名 `providerEnableMcp`）**：
  - `providerConfig(row, source)` 根据 `row.id` 查找 `source.providerInputControls` 中的匹配规则，在展开 `row` 之后显式写入两个条目级投影字段：`enableContextInjection`（默认 `true`）与 `providerEnableMcp`（默认 `true`）。
  - **严禁直接展开整条 rule 对象**，避免规则字段 `enableMcp` 覆盖全局 `source.enableMcp`。
- **主对话门控**：`model/core.js` 必须读取**当前实际执行的请求配置视图**（而非模块级全局 `Config` Proxy），对 Chat API / Responses API / Claude / Gemini 全部 4 种接口统一执行：
  - MCP 工具挂载条件：`Boolean(requestConfig.enableMcp) && requestConfig.providerEnableMcp !== false`（不再限定 `use === 'gemini'`，同时排查清理全仓任何残留的 `geminiEnableMcp` 读取）；
  - **上下文注入**条件：`Boolean(requestConfig.enableHooks) && requestConfig.enableContextInjection !== false`。
  - 当通过 `e.modelProviderId` 显式指定提供商，或主提供商失败回退至 `fallbackProviderId` 时，上述门控与上下文预算均跟随最终实际执行的 `providerConfig` 视图生效。
  - 识图、视频识别、搜索等辅助调用本就不加载 MCP 与主对话上下文注入，不受影响。

### 4. 全 4 种接口「模型总上下文Token数」与历史裁剪预算

- **新增字段（进入 `PROVIDER_FIELDS`）**：
  - `PROVIDER_FIELDS.claude` 新增 `claudeMaxModelTokens`（默认 `128000`）；
  - `PROVIDER_FIELDS.gemini` 新增 `geminiMaxModelTokens`（默认 `128000`）。
  - 后端归一化对两者做合法性校验：解析为有限数字且 `>= 1024` 时采用，否则（含 `undefined` / `null` / `''` / `NaN` / `<= 0` / `< 1024`）回落默认 `128000`；不改变 `connectionVersion` 哈希（仅依赖 `type` / URL / Key / model）。
- **移除旧开关**：
  - 默认配置对象移除 `enableHistoryBudgetTrim`（旧 `config.json` 残留该键时加载与保存均不报错，也不再影响运行时行为）；
  - `trimConversation(messages, config)` 移除 `enableHistoryBudgetTrim` 分支，始终执行上下文预算的 25% 水位线分批裁剪。
- **按协议读取预算（防止顶层残留字段遮蔽）**：
  - `trimConversation` **严格按 `config.type`（`api` / `responses` / `claude` / `gemini`）分发读取**对应协议的 `(maxModelTokens, maxOutputTokens)` 一对字段：
    - `api`：`maxModelTokens` / `apiMaxToken`
    - `responses`：`responsesMaxModelTokens` / `responsesApiMaxToken`
    - `claude`：`claudeMaxModelTokens` / `claudeApiMaxToken`
    - `gemini`：`geminiMaxModelTokens` / `geminiMaxOutputTokens`
  - 仅在 `config.type` 缺失（兼容直接传入精简纯对象的单测或调用）时，按字段存在性回退读取（`maxModelTokens` → `responsesMaxModelTokens` → `claudeMaxModelTokens` → `geminiMaxModelTokens`；输出上限同理）。
  - 数值解析禁止使用 `Number(x) ?? 默认值` 或裸 `||`，统一使用显式正数有限性校验（`const n = Number(v); Number.isFinite(n) && n > 0 ? n : fallback`），总上下文兜底 `128000`、最大回复兜底 `65536`；最终预算沿用既有 `Math.max(1, maxModel - maxOutput)`，再按 `budget * 2` 字符阈值执行 25% 水位线分批裁剪（与既有 OpenAI/Responses 行为保持一致）。

### 5. 领域文档同步

- 更新 `GLOSSARY.md` 中「**提供商账号绑定**」词条定义，移除过时的「路由配置直接落在条目上，不是独立映射表」约束，明确其已与条目级上下文注入、MCP 开关一起归并至「对话 通用设置 → 输入控制与 Bot 路由」表（同时保留 `_Avoid_: 适配器路由表` 边界）。
- 核查 `docs/adr/0018-gemini-prefix-cache-stability.md` 及相关说明文档，确保无过时的 `enableHistoryBudgetTrim` 引用。

## Testing Decisions

好测试只验证公开入口的外部可观察行为，不耦合内部私有函数或实现细节。本次复用仓库内 3 个既有高阶测试缝隙：

1. **配置归一化、自动迁移与锅巴读写缝隙**（复用 `test/providerConfig.test.js`、`test/botReplyWhitelist.test.mjs`）：
   - 通过 `guoba.getConfigData()` / `guoba.setConfigData()` / `normalizeProviders()` 验证：
     - 「对话 通用设置」暴露 `providerInputControls`，4 类提供商子表单不再包含旧三项控制字段，全局不再暴露 `enableHistoryBudgetTrim`；
     - 存量旧配置（含 v0→v1 路径）中各条目上的 `bindBotIds`、`enableContextInjection`、`geminiEnableMcp` 自动无损迁移至 `providerInputControls` 且重载幂等；空白 `bindBotIds`（如 `['  ']`）不生成无意义规则；
     - **防复活回归**：旧配置迁移后清空 `providerInputControls` 并通过保存链路落盘，重载后规则不再复活；
     - 重复 `providerId`、跨规则重复 `bindBotIds`（含数字/字符串同值如 `12345` 与 `'12345'`）、引用不存在或待删除的 `providerId` 均在保存时拦截；
     - **账号候选**遵守 `ADR-0014`（`Bot.uin` 真源 + 离线绑定账号回填，移除保存后不再残留）；
     - Claude 与 Gemini 的「模型总上下文Token数」默认 `128000`（非法/缺省值回落 `128000`）且保存重载幂等。
2. **事件路由与主对话门控缝隙**（复用 `test/botReplyWhitelist.test.mjs`、`test/providerContextInjection.test.mjs`）：
   - 通过 `resolveProviderForEvent(e, source)` 与 `Core.sendMessage()` 验证：
     - Bot 账号路由命中 `providerInputControls` 绑定条目、未绑定账号回落默认条目；
     - 4 种接口（Chat API / Responses API / Claude / Gemini）在主对话中均按 `providerInputControls` 独立控制**上下文注入**与 MCP 工具挂载（含全局开关与条目开关的逻辑与组合，以及未建规则条目默认跟随全局开关）。
3. **历史上下文预算裁剪缝隙**（复用 `test/providerFallback.test.mjs`）：
   - 通过 `trimConversation(messages, config)` 验证：
     - 移除 `enableHistoryBudgetTrim` 后旧 `config.json` 残留该键不报错也不跳过预算裁剪；
     - Chat API / Responses API / Claude / Gemini 分别按 `config.type` 严格读取各自的「模型总上下文Token数 − 回复最大Token数」并按 25% 水位线分批裁剪；
     - **防遮蔽回归**：Claude/Gemini 视图中即使顶层残留 `maxModelTokens: 2048` / `apiMaxToken: 512`，仍严格使用条目自身 `claudeMaxModelTokens` / `geminiMaxModelTokens`（例如 Gemini 设为 `1000000` 时，超过 12.5 万字符但仍在预算内的历史不被提前截断）。

## Out of Scope

- 不新增或修改 **上下文注入** 的 `hookServers` 协议与全局开关位置（仍留在「智能模式」页，遵守 `docs/adr/0016-context-injection-hooks.md`）。
- 不新增独立于「对话」页的新锅巴标签页（输入控制表直接位于「对话 通用设置」内）。
- 不引入 BPE/tiktoken 分词器，也不改变 `trimConversation` 现有的 `budget * 2` 字符估算与 25% 水位线分批裁剪公式（`docs/adr/0018-gemini-prefix-cache-stability.md`）。
- 不为单条规则增加按群号/用户号维度的细粒度路由（路由键仍为 Bot 账号 `self_id`）。

## Further Notes

- 交互原型参考：会话中已通过原型验证「对话 通用设置 → 输入控制与 Bot 路由」+「底层纯净模型池」的分层体验；锅巴实际运行时新增模型条目仍需遵循既有「先保存并刷新页面，再在上层下拉框选择」机制。
- 命名与隔离：`providerConfig(row, source)` 投影条目级 MCP 开关固定使用 `providerEnableMcp`，切勿直接覆盖顶层全局开关键 `enableMcp`。
