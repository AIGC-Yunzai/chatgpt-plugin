# 缓存命中：参考实现 vs 本仓（2026-11-25）

参考仓 `E:/myrepo/参考/binbin-gptplugin/chatgpt-plugin`（分支 v2，HEAD d9e1eeeb），本仓 `E:/myrepo/TRSS-Yunzai/plugins/chatgpt-plugin`（v2，HEAD 6d97b523）。
本仓行号以工作树为准，参考仓行号以 `HEAD` 为准。

## 结论摘要

1. 本轮唯一值得直接吸纳的是 8fb2b9d1 的「记忆块只进本轮请求、不写回历史」：本仓把每轮召回的记忆块永久写进历史，会提前触发按字符裁剪进而整段前缀前移（见待吸纳 1）。
2. 8fb2b9d1 的群快照双阈值（5 条 / 180 秒）不是缓存优化，反而比本仓的窗口折算更快让 system 失效，建议观望（见观望 1）。
3. 8fb2b9d1 的「超限先裁 70% 再清空」能在异常路径保住部分前缀，但与「移除压缩重试链」的取舍冲突，缺超限频率证据，观望（见观望 2）。
4. 8fb2b9d1 的会话键去指纹 + V3 迁移只影响改配置后的首次冷启动，日常前缀不受影响，成本高，不适用（见不适用 / 已否决）。
5. `prompt_cache_retention` 与配套探测、command-map 依赖的 `systemAddition` 继续排除（见不适用 / 已否决）。
6. 缓存观测口径本仓已领先参考（缺字段写「未报告」、无可信分母不给百分比、去重键带 baseUrl），不需要回灌（见本仓领先）。

## 已吸纳（对照表）

| 参考提交 | 本仓落点 | 说明 |
| --- | --- | --- |
| 973b1a41（11-06）让缓存真的能命中 | 2600356f → `utils/openai/cacheUsage.js:1`、`client/ClaudeAPIClient.js:145-161`、`model/core.js:143-353` | 字段解析统一、Claude 断点按 `systemStableLength` 切、turnContext 拆分 |
| a4a94685（11-06）群环境与时间每轮注入 | 2600356f → `model/core.js:249-330`、`apps/chat.js:1067-1069` | `group.tip` 进 turnContext；`groupContextFromLatest` 已删 |
| b28f5fa7（11-06）稳定前缀先于群动态 | 2600356f → `model/core.js:580-590`、`649-665` | 快照拼在 `[name]` 替换后；Gemini 工具轮不改 system（ADR 0017:94） |
| db719973（11-08）易变段全部移出 system | 2600356f → `model/core.js:249-330`、`356-368` | 提问者身份后置到 turnContext 末尾 |
| 6df45b43（11-09）群记录快照前移进 system | 2600356f → `utils/groupSnapshot.js`（与 `6df45b43:utils/groupSnapshot.js` 逐行一致）、`model/core.js:291-322` | 按新消息条数冻结，键含 self_id/窗口/名片/群名 |
| 0598ff6d（11-06）缓存缺失日志按 provider 去重 | 2600356f → `utils/openai/chatgpt-api.js:13`、`utils/openai/responses-api.js:246-248` | 模块级 Set，且本仓去重键补了 baseUrl |
| e32d51db（11-07）三处真问题（非 retention 部分） | `utils/providerFallback.js:87-95` | token 预算分支改为「涨过上界才裁、一次到 70%」 |
| a76b3109（11-07）历史裁剪挪到落库侧 | `apps/chat.js:1109-1112`、`utils/providerFallback.js:61-64` | 落库时一次裁到 70%，避免每轮剔一对 |
| 59538383（11-07）70% 改整数运算 | `utils/providerFallback.js:63` | `count * 7 / 10` 后再向下取偶 |
| 476f6973（11-07）窗口按通道类型取值 | `utils/providerFallback.js:52`、`70-80` | claude 200k / gemini 1M 默认窗口 |
| 1d498cd6（11-07）条数默认回落 50 | `utils/config.js:350` | `chatgptBlockCount: 50` |
| bc6173f8（11-11）移除压缩重试链 | 7bb8b3b0 | 本仓改字符估算；超限兜底另由 6d97b523 自研 |
| 7b9662ce / 7a257505（11-07）锚点窗口 | — | 参考自己 revert（d669ba44 / e1a5ddb5），不适用 |
| 543934a3 / 0e62c86f（docs）ADR 纠偏 | `docs/adr/0017-prompt-cache-layout.md` | 本仓按自己的代码与实测重写，非逐字移植 |

## 待吸纳（按收益/成本排序）

### 1. 记忆块只进本轮请求，不写回会话历史（8fb2b9d1，2026-11-21）

- 改了什么：参考把「记忆块 + 原文」拆开。`apps/chat.js:1053` 先存 `const userInput = prompt`（此时已含 innerOs），`:1054` 才把 `memoryBlock` 前置给本轮请求；历史落盘用 `userInput`（`apps/chat.js:1112`）。注释在 `apps/chat.js:1022-1024` 说明动机：落盘记忆会让之后每轮重放过时记忆。
- 本仓现状（证据）：`apps/chat.js:1038` 直接 `prompt = memoryPrompt + '\n\n' + prompt`，`:1110` 用同一个 `prompt` 落盘。全仓只有这一处写会话历史（`grep "role: 'user', content:" apps/chat.js` 仅 1110 行），没有 `userInput` 之类中间变量。
- 缓存收益：记忆块上限 8 条 × 单条 500 字（`utils/config.js:363`、`utils/memory/store.js:152`，正文格式见 `utils/memory/recall.js:227-247`），按上限粗算可达数千 token（实际占比见「未验证」）。它被永久塞进每条历史 user 消息，历史 `chars` 更早超过 `charCap`，触发 `utils/providerFallback.js:85-95` 的按字符裁剪；裁剪从头部丢整轮，整段前缀前移、缓存作废。条数模式（`chatgptBlockCount=50`）下 token 分支仍会执行，所以这条路径在线上有效。极端情况下历史撑到上下文上限，走 `model/core.js:481-492` 的全量重置，下一轮前缀从 0 开始。消除的是「历史污染 → 提前裁剪 / 重置 → 前缀整段失效」这条间接路径；命中率之外还省 token。
- 成本与风险：只改 `apps/chat.js` 两处（截取 `userInput` 的时机在 innerOs 之后、记忆前置之前；落盘改用 `userInput`）。不动协议与热路径，无新配置。注意保持后处理器/`handler.call` 仍拿到含记忆的 `prompt`（参考也是这么做的），并补一条断言「落盘历史不含 `【历史记忆参考`」。
- 判断：值得吸纳。收益主要是 token 与上下文正确性，缓存收益是间接但真实；不需要真实上游验证。

## 本仓领先（参考未跟进）

- 缺 usage 不补 0：本仓 `client/ClaudeAPIClient.js:213-236`、`utils/openai/responses-api.js:209-259`、`utils/openai/chatgpt-api.js:602` 用「未报告」占位，缺输入量时只报命中绝对量；参考对应实现仍补 0 并算百分比（参考 `client/ClaudeAPIClient.js:212-229`、`utils/openai/responses-api.js:208-236`）。这直接影响能否用日志判断真实命中率。
- 去重键更细：本仓 `utils/openai/responses-api.js:246`、`utils/openai/chatgpt-api.js:570` 为 `providerName || apiBaseUrl || 'default'`；参考 `responses-api.js` 只用 `providerName || 'default'`，未命名通道会共用一个键。

## 观望（缺证据）

### 1. 群记录快照改成「5 条新消息 / 180 秒」双阈值（8fb2b9d1）

- 改了什么：参考 `utils/groupSnapshot.js:19-38` 固定 `REBUILD_NEW_MESSAGES = 5`、`:67-75` 增加「距上次重建 ≥180 秒也重建」；`model/core.js:230-232` 记 `rebuiltAt`，`:294-296` 到 180 秒时绕过 30 秒拉取保护。
- 本仓现状（证据）：`utils/groupSnapshot.js:31-33` 仍是 `max(3, ceil(本轮拉到条数 / 1.5))`（60 条窗口 → 40），`:62-67` 没有时间条件；`model/core.js:296-302` 只有 `fetchedAt` 频率保护。`grep rebuiltAt` 无结果。
- 缓存收益：负向。活跃群里 system 最长 180 秒必换一次文本；本仓则要等「比快照末条更新的消息」攒够 `max(3, ceil(窗口/1.5))` 条才换，冷群只要新增不足 3 条就一直沿用。重建一次就把群记录整段（system 里最长的伪动态段）作废。
- 成本与风险：代码成本低（纯函数 + core 两处），但会推翻 ADR 0017:140「重建只看条数，不看时间」的定论，并把 ADR 记录的「98%→62%」那类损失重新引入。
- 判断：观望。它解决的是「没看见群里刚说的话」，不是命中率；若线上真有该投诉，应单独立项并同时埋点重建次数与命中率，不能以缓存名义移植。

### 2. 上下文超限先裁 70% 重试、裁不动才清空（8fb2b9d1）

- 改了什么：参考新增 `utils/providerFallback.js:142-150` `trimForOverflow()`（复用 `trimConversation`，没缩小返回 null）；`model/core.js` 用 `attemptConversation` + `__overflowRetried` 先裁一次重试，仍超限才清空（提交正文「上下文超限改为先裁 70% 重试、裁不动才清空」）。
- 本仓现状（证据）：`model/core.js:481-492` 捕获包含 `context_length_exceeded` 的错误后直接 `resetOverflowConversation`（`:125-131` 删 Redis 键）；`grep trimForOverflow` 无结果。
- 缓存收益：超限时保留约 70% 前缀，而重置让下一轮从 0 开始；只在异常路径生效，正常轮次无差别。
- 成本与风险：中高。要把裁剪后的 messages 贯穿主/备尝试，并防止回退链「原始 + 裁剪」变 4 次请求；还要把超限识别从单一字符串扩成关键词集。更关键的是它与 7bb8b3b0 移除压缩重试链的决策张力：当时的理由正是「裁剪会让 system 按不同窗口重建成不同长度，缓存前缀每次都作废」。
- 判断：观望。需要日志证明超限频率；若每月仅零星几次，不值得为此恢复重试链。

## 不适用 / 已否决

- `prompt_cache_retention=24h` + 锅巴项 + 去参重试/负缓存（a2ff8c18、e32d51db 第 2/3 点、02bcbe2f）：已否决。本仓生产代码 grep 无该字段，只有 ADR 0017:175 与 `.scratch/prompt-cache-port/spec.md:102` 记录「不引入」。
- command-map 与 `systemAddition`（c4d134bd、6820f81e、8fb2b9d1 的接线）：本仓 `model/core.js:1413-1417` 的 `collectTools` 只返回 `funcMap/systemDynamic/promptAddition`，无指令地图功能，不适用。
- 锚点窗口（7b9662ce / 7a257505）：参考已 revert（d669ba44 / e1a5ddb5），本仓未引入，不适用。
- 会话键 V3 / 去连接指纹（8fb2b9d1）：本仓 `utils/providers.js:25-26` 仍是 `CHATGPT:CONVERSATIONS_V2:<id>:<connectionVersion>:<scope>`。只有改通道配置时才会换键冷启动，日常请求前缀不受影响；参考配套了 `utils/conversationMigration.js` 400+ 行懒迁移，成本远大于缓存收益，就本主题不适用。
- 参考 ADR 里「群记录 5 分钟 TTL、放 turnContext」的段落（参考 `docs/adr/0017-prompt-cache-layout.md:135-143`）：是 2026-11-07 的旧设计，已被 6df45b43 的「快照前移进 system」推翻，参考代码自身也已不一致，不适用。
- 已核 `git show --stat` 后确认与缓存无关并排除：47539ac4（会话分流）、817cb428（绘图）、b67b4a47（去同群队列）、589298b9（权限）、d9e1eeeb（迁移补漏）、0e62c86f（文档清理）。

## 未验证

- 本仓生产命中率与 groupSnapshot 重建频率：本仓无生产日志；ADR 0017 明确说明只做了本地回归。
- 5 条/180 秒阈值对命中率的实际影响：参考提交未给出命中率数据，只有「滞后上界」的推导。
- 记忆块的实际 token 占比：只知道上限（8 条 × 500 字），没有按真实日志统计；文中「数百至上千 token」是范围判断，不是实测。
- 并发写同一会话是否造成前缀跳变：本仓只有 ChatCooldown，参考另有 `utils/scopeLock.js`；未见日志证据证明本仓发生过覆盖，未验证。
