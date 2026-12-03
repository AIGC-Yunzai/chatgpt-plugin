# 02: 补齐 Claude/Gemini 模型总上下文 Token 数并移除按上下文预算自动裁剪历史开关

**What to build:** 为 Claude 与 Gemini 提供商条目补齐「模型总上下文Token数」（默认均为 `128000`），从默认配置与锅巴「全局」页移除「按上下文预算自动裁剪历史」（`enableHistoryBudgetTrim`）开关，并让 `trimConversation` 严格按 4 种接口各自的总上下文与最大回复上限统一执行 25% 水位线分批裁剪。

**Blocked by:** 01

**Status:** done

- [x] **Claude 与 Gemini 新增模型总上下文 Token 数**：
  - `PROVIDER_FIELDS.claude` 新增 `claudeMaxModelTokens`（默认 `128000`），`PROVIDER_FIELDS.gemini` 新增 `geminiMaxModelTokens`（默认 `128000`），在默认配置中提供对应默认值；确认不改变 `connectionVersion` 哈希计算；
  - 后端归一化对 `claudeMaxModelTokens` / `geminiMaxModelTokens` 做合法性校验（有限数字且 `>= 1024` 时采用，否则含 `undefined` / `null` / `''` / `NaN` / `<= 0` / `< 1024` 一律回落 `128000`）；
  - 锅巴「Claude 提供商」与「Gemini 提供商」子表单中，紧邻各自的最大回复 Token 字段新增「模型总上下文Token数」`InputNumber`（`min: 1024`，默认 `128000`），同步 `getConfigData()` / `setConfigData()`，存量旧条目未填该字段时自动回落 `128000` 且保存重载幂等。
- [x] **移除 `enableHistoryBudgetTrim` 全局开关与文档核查**：
  - 默认配置移除 `enableHistoryBudgetTrim`；
  - 锅巴「全局」页移除「按上下文预算自动裁剪历史」（`enableHistoryBudgetTrim`）开关（若旧 `config.json` 残留该键，加载与保存均不报错，也不再影响运行时行为）；
  - 核查 `docs/adr/0018-gemini-prefix-cache-stability.md`、`GLOSSARY.md` 及相关说明文案，清理或更新任何过时的 `enableHistoryBudgetTrim` 引用。
- [x] **全 4 种接口统一上下文预算裁剪（防顶层残留遮蔽）**：
  - `trimConversation(messages, config)` 移除 `enableHistoryBudgetTrim` 条件判断，始终在条数裁剪之后按模型上下文预算执行既有的 25% 水位线分批裁剪；
  - **严格按 `config.type`（`api` / `responses` / `claude` / `gemini`）分发读取**对应协议的 `(maxModelTokens, maxOutputTokens)` 一对字段（`api`: `maxModelTokens`/`apiMaxToken`；`responses`: `responsesMaxModelTokens`/`responsesApiMaxToken`；`claude`: `claudeMaxModelTokens`/`claudeApiMaxToken`；`gemini`: `geminiMaxModelTokens`/`geminiMaxOutputTokens`），仅在 `config.type` 缺失时按字段存在性回退兼容纯对象调用；
  - 数值解析禁止使用 `Number(x) ?? 默认值` 或裸 `||`，统一用显式有限正数校验（总上下文兜底 `128000`、最大回复兜底 `65536`），最终预算沿用 `Math.max(1, maxModel - maxOutput)`，阈值仍为 `budget * 2` 字符。
- [x] **自动化测试与全量门禁**：
  - 更新 `test/providerFallback.test.mjs`、`test/providerConfig.test.js`（及受影响的 `test/providerClients.test.mjs` 等）：移除 `enableHistoryBudgetTrim` 开关用例，新增：① Claude/Gemini 总上下文字段默认值、非法值回落与保存重载幂等测试；② 4 种接口各自预算生效测试（含 Gemini 调大至 `1000000` 时长历史不被 12.5 万字符提前截断）；③ 防遮蔽回归测试（`source` 顶层残留 `maxModelTokens: 2048` / `apiMaxToken: 512` 时不遮蔽 Claude/Gemini 自身预算）；④ 旧配置残留 `enableHistoryBudgetTrim: false` 不报错且不跳过预算裁剪测试；
  - 执行 `npm run check` 全绿。

## Comments

- **验收与测试覆盖**：
  - Claude/Gemini `claudeMaxModelTokens` / `geminiMaxModelTokens` 默认 `128000`、非法值回落、不改 `connectionVersion`、锅巴子表单位置与保存重载幂等、移除 `enableHistoryBudgetTrim` 且旧配置残留不报错：`test/providerConfig.test.js`。
  - `trimConversation` 移除 `enableHistoryBudgetTrim` 开关分支、旧配置残留不跳过裁剪、4 种接口按 `config.type` 严格读取各自预算（含 Gemini 1M 长历史不被截断）与防顶层残留字段遮蔽：`test/providerFallback.test.mjs`。
  - 文档核查：`docs/adr/0018-gemini-prefix-cache-stability.md` 与 `GLOSSARY.md` 全仓检索确认无过时 `enableHistoryBudgetTrim` 引用。
- **双轴审查与收敛结论**：
  - 首轮 Spec 审查通过（全部验收项已满足，无偏差或 scope creep）；首轮 Standards 审查无硬违规，提出 2 项低风险微调建议（`firstPositiveNumber` 复用 `parsePositiveNumber` 并由 `PROVIDER_BUDGET_FIELDS` 派生回退字段清单、补充 `typeof value === 'object'` 拦截）。已完成微调并纳入全量 `npm.cmd run check` 与全局双轴终审验证。
