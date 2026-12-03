# 01: 输入控制与 Bot 路由表上提、存量自动迁移及全 4 种接口运行时门控

**What to build:** 将「绑定 Bot 账号」「启用上下文注入」「启用 MCP」从 4 类模型提供商子表单中抽离，统一上提至锅巴「对话 通用设置」的「输入控制与 Bot 路由」表（`providerInputControls`），完成存量配置无损自动迁移（含防复活落盘）、保存校验与全 4 种接口的主对话运行时路由及门控，并同步更新领域术语表。

**Blocked by:** None (可立即开工)

**Status:** done

- [x] **数据结构与存量自动迁移（归一化顺序与防复活闭环）**：
  - 顶层默认配置新增 `providerInputControls: []`，每条规则包含 `{ providerId, bindBotIds, enableContextInjection, enableMcp }`（默认值依次为 `''`、`[]`、`true`、`true`，缺省/未触碰 `Switch` 严格按 `!== false` 落为 `true`）；当旧配置未定义 `providerInputControls`（`undefined`）时先初始化为 `[]` 再迁移；
  - `PROVIDER_FIELDS.gemini` 移除 `geminiEnableMcp`；4 类提供商条目归一化输出不再保留 `bindBotIds`、`enableContextInjection`、`geminiEnableMcp`（且这些控制字段不参与 `connectionVersion` 计算）；同步检查 `migrateProviders`（v0→v1）确保旧顶层 `geminiEnableMcp: false` 不会断链丢失；
  - 归一化执行顺序固定为：先归一化 4 类提供商条目并清洗旧条目 `bindBotIds`（转字符串 → `trim()` → 过滤空串 → 去重），仅收集存在真实非默认控制值（清洗后 `bindBotIds.length > 0`、`enableContextInjection === false` 或 Gemini `geminiEnableMcp === false`）的旧条目 → 再合并迁移至 `providerInputControls`（已有该 `providerId` 规则时以新表为准不覆盖）→ 最后执行规则校验；
  - **持久化防复活**：保存链路（`Config.commit` 与锅巴 `setConfigData`）在全量校验通过后，必须将剥离旧三字段后的 `modelProviders` 与整数组克隆后的 `providerInputControls`（严禁按下标 merge）一并落盘，保证清空规则保存后重载不再复活。
- [x] **规则校验与冲突拦截（按顺序执行）**：
  - 先校验 `providerInputControls` 为数组且每条规则 `providerId` 非空并指向当前存在的提供商条目（删除仍被 `providerInputControls` 引用的模型条目时同样抛错拦截，报错指出条目名称）；
  - 再校验 `providerId` 在 `providerInputControls` 内唯一，同一模型条目重复建规则时报错拦截；
  - 再清洗去重每条规则的 `bindBotIds`（统一转字符串再 `trim()` 去重，防止 `12345` 与 `'12345'` 绕过），并校验同一 Bot 账号（`self_id`）跨所有规则最多绑定一次，冲突时报错指出冲突账号与两个目标提供商标签。
- [x] **锅巴面板布局、三点同步与账号候选**：
  - 同步更新 `guoba.support.js` 的 `schemas`、`getConfigData()` 与 `setConfigData()`；
  - 「对话 通用设置」紧跟「失败回退模型提供商」之后新增 `providerInputControls` 多条目 `GSubForm`（标签「输入控制与 Bot 路由」，`bottomHelpMessage` 提示新增或改名提供商后需先保存并刷新再选），包含 `providerId`（`Select`，涵盖全部 4 类接口条目，必填）、`bindBotIds`（`Select`，`mode: 'tags'`）、`enableContextInjection`（`Switch`，默认 `true`）与 `enableMcp`（`Switch`，默认 `true`）；
  - 下方 4 类提供商 `GSubForm`（Chat API / Responses API / Claude / Gemini）不再暴露「绑定 Bot 账号」「启用上下文注入」「启用 MCP」；
  - **账号候选**严格遵守 `docs/adr/0014-bot-account-candidates-from-uin.md`（以 `Bot.uin` 为真源，`Bot.bots` 仅降级取昵称与适配器名，严禁遍历 `Bot.bots` 键），并将「**Bot 响应白名单**」与 `providerInputControls` 中当前仍引用的离线账号回填为「（当前未登录）」候选（移除保存后不再残留）。
- [x] **事件路由与全 4 种接口主对话运行时门控**：
  - `resolveProviderForEvent(e, source)` 改为从 `source.providerInputControls` 匹配 `eventBotId(e)`，保持优先级：`e.modelProviderId` > 命中的绑定规则 > 全局 `defaultProviderId`；
  - `providerConfig(row, source)` 在展开 `row` 之后显式投影 `enableContextInjection`（默认 `true`）与 `providerEnableMcp`（默认 `true`），严禁直接展开 rule 对象覆盖全局 `source.enableMcp`；
  - `model/core.js` 读取当前实际执行的请求配置视图（非模块级全局 `Config` Proxy，且 `e.modelProviderId` 覆盖或主备回退切换时各自生效），对 Chat API / Responses API / Claude / Gemini 全部 4 种接口统一执行：`enableMcp = Boolean(requestConfig.enableMcp) && requestConfig.providerEnableMcp !== false`，**上下文注入**条件为 `Boolean(requestConfig.enableHooks) && requestConfig.enableContextInjection !== false`；同步排查清理全仓残留的 `geminiEnableMcp` 读取。
- [x] **领域文档与自动化测试**：
  - 更新 `GLOSSARY.md` 中「**提供商账号绑定**」词条，移除过时的「直接落在条目上，不是独立映射表」约束；
  - 更新并补齐 `test/providerConfig.test.js`、`test/botReplyWhitelist.test.mjs`、`test/providerContextInjection.test.mjs`（以及任何引用旧三字段的既有测试，如 `test/providerFallback.test.mjs` / `test/providerClients.test.mjs`），覆盖旧配置迁移、防复活回归、4 接口独立 MCP/上下文注入门控（含全局与条目开关逻辑与组合）、重复条目/跨规则重复 Bot/悬空引用拦截、离线账号回填与锅巴表单结构断言，执行 `npm run check` 全绿。

## Comments

- **验收与测试覆盖**：
  - 数据结构、v0/v1 迁移、空白 `bindBotIds` 过滤、防复活落盘与规则三步顺序校验：`test/providerConfig.test.js`（`输入控制与 Bot 路由表…`、`输入控制与 Bot 路由表校验…`、`锅巴面板布局…`、`resolveProviderForEvent…`）。
  - 锅巴 `providerInputControls` 账号候选（`Bot.uin` 真源 + 离线回填与移除后不残留）：`test/botReplyWhitelist.test.mjs`。
  - 事件路由、主备回退与全 4 接口主对话 MCP / 上下文注入门控：`test/geminiProviderMcp.test.mjs`、`test/providerContextInjection.test.mjs`、`test/providerBotBinding.test.mjs`、`test/timeContextTailSink.test.mjs`、`test/groupMergeFixedTools.test.mjs`。
  - 全量验证：`npm.cmd run check` 全绿（`test:config` 64/64，`test:providers` 117/117）。
- **双轴审查与聚焦复核结论**：
  - 首轮 Standards 无硬违规，提出 3 项建议（`normalizeBindBotIds` 注释同步、`findInputControl` 对 `providerId` 做 `trim()`、抽离 `normalizeProviderInputControls` 消除 `Divergent Change`）；首轮 Spec 无缺失与 scope creep，提出 2 项边界偏差（三步校验合在单次遍历导致顺序交错、删除被引用条目仅报 `providerId` 未报原条目名）。
  - 已全部修复（拆出独立三趟遍历的 `normalizeProviderInputControls`，`Config.commit` 透传旧配置 `target` 以便删除报错输出 `providerLabel(prev)`，补齐顺序校验与名称报错测试），复测全绿并通过第 1 轮 Standards + Spec 聚焦复核（均 PASS，无阻塞项）。
