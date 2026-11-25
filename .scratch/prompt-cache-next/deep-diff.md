# 逐文件深比：参考仓 vs 本仓（2026-11-25）

参考仓 `E:/myrepo/参考/binbin-gptplugin/chatgpt-plugin`（v2，HEAD d9e1eeeb）；本仓 `E:/myrepo/TRSS-Yunzai/plugins/chatgpt-plugin`（v2，HEAD 6d97b523 + 未提交改动）。行号均以两侧工作树/HEAD 为准。

## 一句话结论

**真正的高频 CPU 热点 `_buildMessages` 两边逐行相同，参考仓也没修**：每加一条历史就把 system + 已收消息全部重扫一遍，本机微基准 1000 条 579ms、同步阻塞事件循环。参考仓值得引入的“性能类”改动只有两处：超限不重试（省 1~2 次满额请求）和 Gemini 重连 60s→2s；上下文类值得引入的是“记忆块不落库”“scope 锁”“超限关键词表”。群快照双阈值与超限先裁后清仍建议观望。

## 文件级差异（只列与性能/上下文有关）

| 文件 | 参考仓 | 本仓 | 结论 |
| --- | --- | --- | --- |
| `utils/openai/chatgpt-api.js` | `_buildMessages:700`、估算循环 `730-737` | `_buildMessages:643`、估算循环 `673-680` | **逐行相同，均 O(n²)** |
| `utils/openai/responses-api.js` | usage 统计较旧 | 本仓“未报告”口径更准 | 本仓领先，无性能差异 |
| `utils/openai/types.ts` | 无 `turnContext` 类型 | 有 `turnContext` | 本仓领先 |
| `utils/providerFallback.js` | 多 `isContextOverflowError:39`、`trimForOverflow:142` | 无 | 超限识别/重试有差异 |
| `model/core.js` | `runAttempt:533`、`clearOverflowConversation:453` | `resetOverflowConversation:125`、catch `480-491` | 超限策略不同 |
| `apps/chat.js` | 记忆块不落库 `1053-1054/1112`、scope 锁 `801-819`、冷却前置 `757-767` | 记忆落库 `1038/1110`、无 scope 锁、冷却在 `1016` | 上下文/并发有差异 |
| `utils/groupSnapshot.js` | 固定 5 条 / 180 秒 `23-26,67-75` | 窗口折算 `31-33,62-68` | 上下文新鲜度 vs 缓存 |
| `utils/memory/*` | `recall.js` 仅多 5 行注释；其余是 file 后端/软关闭 | 无 file 后端 | 召回热路径无差异 |
| `client/*` | Gemini 重连 `2s:348`；usage 较旧 | Claude 双断点/usage 较新；Gemini 默认 60s | 各有领先 |

## 已确认的残余热点（按影响排序）

### 1. `_buildMessages` 每加一条消息就重扫全部 token（O(n²)，阻塞事件循环）

- 本仓实现与实测：`utils/openai/chatgpt-api.js:673-680` 的 `do` 循环里，每轮 `for (const message of nextMessages) nextNumTokensEstimate += estimateMessageTokens(message)`；`nextMessages` 已含 system（可 20k 字符）和已收历史，所以第 k 轮重扫 k 条。`estimatePromptTokens` 还用 `text.match(/[\u4e00-\u9fff…]/g)` 为每次调用分配一个 CJK 数组（`:60-64`）。ts 镜像同问题：`utils/openai/chatgpt-api.ts:793-795`。
- 参考仓实现：`utils/openai/chatgpt-api.js:730-737` 与 `utils/openai/chatgpt-api.ts:754-756` **逐行相同**；`git log -S"nextNumTokensEstimate"` 两边最后一次改动都是 `786f3f7f`（2026-05-23）。参考仓没有增量累加、没有按 id 缓存、没有批量读取。
- 差距与修法：不是“取历史慢”。`_getMessageById` 由 `createAttemptHistory` 提供，是内存 `Map.get`（`utils/providerFallback.js:16-20`），不是 Redis；因此没有“批量取历史”可做。改法只需把 token 累加移出内层循环：初始化 `runningTokens = estimate(system) + Σ estimate(currentRequestMessages) + turnContextTokens`，每插入一条 parent/tool 消息时只加新块的估算值；`overBudget` 用 `runningTokens * 1.2` 判断。`nextMessages.slice(0, offset).concat(...)`（本仓 `725-729/746-749`，参考 `782-786/803-806`）也可改成原地 `splice`，但它不是主因。
- 收益/成本：本机微基准（8k 字符 system + 300/1000 条消息，仅 token 估算）：300 条 **121.9ms → 0.5ms**，1000 条 **579.3ms → 0.9ms**（约 640 倍）；数组 `slice+concat` 1000 条仅 6.9ms（约 1.2%）。改动约 20 行 × js/ts 两份，估算口径不变，风险低；收益是每个请求（尤其工具轮每轮再跑一次）少一次几百毫秒的同步阻塞。

### 2. 超限先重试 2~3 次满额请求，再重置；且只认一个错误串

- 本仓实现与实测：`utils/providerFallback.js:25` 的尝试链是 `[main, main, ...(backup ? [backup] : [])]`；`:35-38` 的 catch 没有超限判断，所以第一次 `context_length_exceeded` 会先重试同一主通道，再试备用。`model/core.js:480-491` 要等整条链全部失败后才 `resetOverflowConversation(:125-131)`。更糟的是 `:486` 只匹配 `includes('context_length_exceeded')`：Claude 的 `prompt is too long`、Gemini 的 `exceeds the maximum number of tokens`、Responses 的 `maximum context length` 都不会触发重置，于是每条消息都会重复“3 次满额请求 + 不重置”。
- 参考仓实现：`utils/providerFallback.js:39-42` 有统一关键词表 `CONTEXT_OVERFLOW_KEYWORDS`；`:57-59` 在 catch 里直接 `if (isContextOverflowError(err)) throw err`，不再重试；`model/core.js:533-558` 才进入“裁一次/清空”的恢复。提交 `8fb2b9d1`（2026-11-21）加入。
- 差距与修法：把关键词表与“超限错误不参与回退重试”先移植过来。若想保留备用通道机会，可只跳过“同一主通道的重复重试”，仍允许 backup 试一次；不要顺手移植 `trimForOverflow`（见观望）。
- 收益/成本：每次超限少 1~2 次全量请求；而每次请求都会再跑一遍 #1 的 O(n²) 扫描，所以实际节省是“1~2 次完整上下文请求 + 1~2 次 O(n²)”。代码小，且同时修掉 Claude/Gemini/Responses 不重置的长期故障。提交依据：参考 `8fb2b9d1`，本仓 `6d97b523`/`7bb8b3b0` 的现有取舍。

### 3. 记忆块被永久写入历史（token 与裁剪成本，参考已修）

- 本仓实现与实测：`apps/chat.js:1038` 直接 `prompt = memoryPrompt + '\n\n' + prompt`；`:1110` 落库用的就是同一个 `prompt`。全仓只有这一处写 user 历史（`grep "role: 'user', content:" apps/chat.js` 仅 1110）。默认最多 8 条 × 单条 500 字（`utils/config.js` 记忆上限、`utils/memory/store.js` 写入上限），每轮历史都会重放旧记忆。
- 参考仓实现：`apps/chat.js:1053` 先保存 `const userInput = prompt`（已含 innerOs），`:1054` 才把 `memoryBlock` 前置给本轮请求，`:1112` 落库用 `userInput`。提交 `8fb2b9d1`。
- 差距与修法：照参考拆成 `userInput` 与 `prompt` 两个变量；落库、`previousConversation.messages` 用 `userInput`，请求、后处理器仍用含记忆的 `prompt`。
- 收益/成本：2 行改动。省 token，并让 `utils/providerFallback.js:85-95` 的字符预算更晚触发；触发裁剪会从头部丢整轮，前缀整体前移。这是间接的缓存收益，已在 `.scratch/prompt-cache-next/research.md` 详述，此处按性能/上下文复记。

### 4. 已逐项核对、确认不是热点的 suspect

- `createAttemptHistory`：`utils/providerFallback.js:4-21` 与参考逐行一致；实测 300 条 0.13ms、1000 条 0.23ms（每次调用），不值得改。
- `trimConversation`：`utils/providerFallback.js:89-95` / 参考 `109-115` 的 `result = result.slice(2)` 确实是 O(n²)，但只在字符预算超界时进入，且条数受 `chatgptBlockCount`（默认 50，`utils/config.js:350`）约束；两边相同，未实测到可观耗时，暂不单独立项。
- `syncInnerOs`：`utils/innerOs.js:89-140` 两次线性 `find/filter`，两边文件逐字节一致；每条请求两次调用（`utils/openai/chatgpt-api.js:305/316`），开销可忽略。
- `buildMemoryPrompt`：`utils/memory/recall.js:277-320` 函数体与参考一致，参考只在 `269-276` 多 5 行注释；Redis 原文读取两边都已是 200 条一批的 `mGet`（`utils/memory/store.js:1148-1155`）。
- `collectTools`：本仓 `model/core.js:1232-1420` 与参考 `1340-1553` 主流程一致，都是每请求 `new` 一遍工具；参考只多了 DrawImage/command-map。真正的外部调用是 `e.bot.pickMember`（本仓 `1368`），两边都没缓存，未验证耗时。
- `JSON.stringify` 会话：本仓 `apps/chat.js:1122`、参考 `1124` 都是每轮序列化整份历史；node-redis 需要字符串，属必要成本，两边无差异。

## 其它值得引入的改动

1. **scope 级在途锁（与 V3 解耦）**：参考 `utils/scopeLock.js:45-74` 用 `SET NX EX 600`，`apps/chat.js:801-819` 把“读历史→请求→写历史”包进 `try/finally`；正常回复最多等 1s（`:59`），自主回复不等。本仓没有该文件/调用（grep `acquireScopeLock|SCOPE_LOCK` 无结果）。本仓冷却键是 `CHATGPT:COOLDOWN:<group>:<user>`（`utils/chatCooldown.js:20-21`），`groupMerge` 下不同用户共用一个会话键，且主人完全绕过冷却，两个并发请求会各自读旧历史、后写覆盖前写。成本每轮 1 次 `SET NX` + 1 次 `DEL`，锁粒度用现有 `providerConversationKey` 的 scope 即可，不需要 V3 迁移。缺线上覆盖日志，但竞态机制是确定的。
2. **Gemini 连接重试 60s→2s**：参考 `client/CustomGoogleGeminiClient.js:348` 传 `delayMs: 2000`；本仓 `client/CustomGoogleGeminiClient.js:340-350` 未传，沿用 `utils/network-retry.js:70` 的 60s 默认。提交 `bc6173f8`；本仓 `7bb8b3b0` 提交正文已注明“未移植”。改动 1 行，只影响连接失败重试，收益明确。
3. **冷却检查前置到读历史之前（小）**：参考 `apps/chat.js:757-767` 在 `abstractChat` 入口先查冷却，冷却中的消息不会执行 `structuredClone(Config.getConfig())`、provider 解析、`redis.get` + `JSON.parse`；本仓先读历史（`apps/chat.js:980-992`）再查冷却（`1016-1025`）。高频被冷却刷屏时有小收益，正常流量可忽略。

## 观望

1. **群快照改成 5 条 / 180 秒双阈值**（参考 `utils/groupSnapshot.js:23-26,67-75`、`model/core.js:295-302`；本仓 `utils/groupSnapshot.js:31-33,62-68`、`model/core.js:291-302`，无 `rebuiltAt`）。它解决“别人刚说的话 33 条内进不了快照”，但会让 system 文本更早变化，与 ADR 0017 的缓存结论相反；参考也没给命中率数据。建议单独立项并同时埋点重建次数/命中率，不以缓存名义直接移植。
2. **超限先裁 70% 再清空**（参考 `utils/providerFallback.js:142-150`、`model/core.js:533-558`）。本仓 `7bb8b3b0` 已明确移除压缩重试链，理由是裁剪会让 system 按不同窗口重建、前缀作废；且“单条消息本身超限”裁不掉。缺超限频率证据，先做 #2 的“不重试 + 关键词表”即可，不必恢复裁剪。
3. **工具实例缓存/collectTools 结果缓存**：两边都没有；配置可运行期热改，按配置签名缓存容易产生“改了锅巴不生效”的问题，无参考实现，不建议本轮做。

## 不适用 / 已否决

- `prompt_cache_retention=24h` 及其 400 探测/负缓存（参考 `a2ff8c18`、`e32d51db`、`02bcbe2f`；本仓 ADR 0017 已记“不引入”）。
- command-map 依赖的 `systemAddition`（参考 `8fb2b9d1` 的 `collectTools` 接线；本仓无该功能，且已否决）。
- 锚点窗口（参考 `7b9662ce/7a257505`，已被 `d669ba44/e1a5ddb5` revert）。
- 会话键 V3 / 去连接指纹 + `conversationMigration.js` 懒迁移（参考 `8fb2b9d1`、`d9e1eeeb`；本仓 `utils/providers.js` 仍是 V2 键）。注意：scope 锁可独立引入，不要连带 V3。
- 参考的 memory file 后端（`rawStore.js/autoMigrate.js/migrateRawToFile.js`）、绘图、会话分流、更新四象限（`updateGuard/updateProbe`）、`replyClaims`：均属功能/可靠性，不是本主题的性能改动。
- 参考 `model/conversation.js` 把批量 `UNLINK` 改成按 scope 清理；本仓 `model/conversation.js` 的批量删除对“结束全部对话”更快，**本仓领先，不要回灌**。
- 参考的 usage 日志补 0、`providerName` 单键去重、去掉 `systemPersonaLength`：本仓已领先或已有更细实现，不回灌。

## 未验证

- `_buildMessages` 的线上占比：微基准是纯 CPU；真实请求还包含模型耗时。但 579ms/1000 条是同步阻塞，会卡住同进程其它会话，这一点不依赖线上采样。
- 超限频率与各上游错误措辞：未统计；关键词表可能仍需按实际网关补充。
- 记忆块实际 token 占比：只知道上限（8×500 字），没有按真实日志统计。
- scope 锁的争用率与 1s 等待影响：本仓无覆盖日志；机制确定但线上频率未知。
- 群快照 5 条/180 秒对命中率的实际影响：参考提交只有滞后上界推导，没有命中率数据。
- `collectTools` 里 `e.bot.pickMember` 的耗时：需要 Yunzai 运行时，未单独测。

## 参考仓也没修（明确列出）

- `_buildMessages` 的 O(n²) token 重扫：本仓 `utils/openai/chatgpt-api.js:673-680` / 参考 `730-737`，两边最后一次改动同为 `786f3f7f`。
- `trimConversation` 的 `slice(2)` 循环：本仓 `utils/providerFallback.js:89-95` / 参考 `109-115`。
- `createAttemptHistory`、`syncInnerOs`、`collectTools`、`buildMemoryPrompt`：无任何性能向差异。
- 两边都没有“批量取历史”或“按 id 缓存估算值”；`_getMessageById` 本来就是内存 Map，不需要批量。
- 两边都每轮 `JSON.stringify` 整份会话；这是 Redis 写入的必要成本，没有被优化。
