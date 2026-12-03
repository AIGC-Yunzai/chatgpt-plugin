# 01: 提供商账号绑定核心模型、保存查重与锅巴面板配置

**What to build:** 在 4 类模型提供商（Chat API / Responses API / Claude / Gemini）条目上新增「提供商账号绑定」配置（`bindBotIds`），支持配置清洗、跨条目重复绑定保存拦截与统一事件路由解析 `resolveProviderForEvent(e, source)`，并在锅巴 4 类提供商子表单中复用基于 `Bot.uin` 的账号候选暴露多选框，使主人可以直接按 Bot 账号配置各端归属。

**Blocked by:** None (可立即开工)

**Status:** done

- [x] 4 类模型提供商条目（`api`、`responses`、`claude`、`gemini`）在 `normalizeProviders` 中仿 `PROVIDER_NOTE_FIELDS` 独立保留并清洗 `bindBotIds`（**不得加入 `PROVIDER_FIELDS`**；默认 `[]`，支持数组或分隔串转数组、去空白、去重），不纳入 `connectionVersion` 哈希计算（修改 `bindBotIds` 不改变已有会话 Key）。
- [x] `normalizeProviders` 跨 4 类全部提供商条目执行 `bindBotIds` 全局查重：当同一个 Bot 账号同时出现在 2 个及以上条目时，抛出包含冲突账号与冲突条目名称的错误并阻断保存。
- [x] 提供统一事件路由解析函数 `resolveProviderForEvent(e, source)`：优先使用已存在于配置中的 `e?.modelProviderId`（若该 ID 无效或已删除则降级进入下一步）；其次按 `eventBotId(e)` 匹配已绑定该账号的提供商条目；未命中或缺失账号标识时回落全局 `defaultProviderId`。
- [x] 锅巴面板 4 类提供商 `GSubForm` 均新增「绑定 Bot 账号」多选下拉（`Select`，`mode: 'tags'`），复用遵守 `docs/adr/0014-bot-account-candidates-from-uin.md` 的账号候选逻辑（以 `Bot.uin` 为真源，`Bot.bots` 仅降级取昵称与适配器名，严禁遍历 `Bot.bots` 键），并将「Bot 响应白名单」与所有提供商条目的已保存离线账号回填为「（当前未登录）」候选。
- [x] 配套单元测试覆盖上述全部行为（含 `normalizeProviders` 清洗/查重/`connectionVersion` 不变性、`resolveProviderForEvent` 全部优先级与失效 `modelProviderId` 降级分支，以及复用既有子进程缝隙验证锅巴 4 类表单候选与离线保留），且全仓 `npm run check` 通过。

## Comments

- 实现与测试对应：
  - `utils/providerProfiles.js` 新增 `normalizeBindBotIds` 并在 `normalizeProviders` 中清洗 4 类条目的 `bindBotIds`、执行跨条目全局查重；`test/providerConfig.test.js` 用例「4 类提供商 bindBotIds 清洗去重、不进 PROVIDER_FIELDS、不影响 connectionVersion，跨条目重复绑定报错拦截」覆盖。
  - `utils/providers.js` 新增 `resolveProviderForEvent(e, source)`；`test/providerConfig.test.js` 用例「resolveProviderForEvent 按 modelProviderId > 账号绑定 > 全局默认 解析，失效 ID 安全降级」覆盖。
  - `guoba.support.js` 扩展 `botAccountOptions` 回填所有提供商已保存的离线 `bindBotIds`，并在 4 类提供商 `GSubForm` 中新增 `bindBotIds` 多选下拉；`test/botReplyWhitelist.test.mjs` 用例「锅巴 4 类提供商子表单暴露绑定 Bot 账号多选框，复用 Bot.uin 候选并回填离线绑定账号，冲突保存被拦截」覆盖。
- 双轴审查结论：Standards 轴硬违规 0 处（顺手收拢 `botAccountOptions` 中 2 处重复的离线账号回填为局部 `addOffline` 辅助函数；`normalizeBindBotIds` 与 `botReplyWhitelist` 保存清洗的轻微重复暂保留）；Spec 轴零发现，全部 5 项验收通过。全量 `npm.cmd run check` 通过。
