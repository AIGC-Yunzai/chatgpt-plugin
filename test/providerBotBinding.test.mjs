import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import { createToolForwardMock } from './fixtures/toolForwardMock.mjs'

// 隔离宿主框架、媒体、外部工具与 HTTP/SubLLM 边界；执行真实路由、回退、会话指令与跟随链路。
mock.module('../../../lib/plugins/plugin.js', { defaultExport: class {
  reply(...args) { return this.e?.reply?.(...args) }
} })
mock.module('../../../lib/common/common.js', { defaultExport: {} })
mock.module('../utils/tts/microsoft-azure.js', { defaultExport: {} })
mock.module('../utils/mcp.js', { defaultExport: { getTools: () => [], isInitialized: () => false } })
mock.module('../utils/toolForward.js', { namedExports: createToolForwardMock().namedExports })
mock.module('../utils/proxy.js', { namedExports: { getProxy() {}, async newFetch() { return { ok: true } } } })
mock.module('../utils/hostedTools.js', { namedExports: { getEnabledHostedBuiltinTools: () => [] } })
mock.module('../utils/tts.js', { namedExports: { convertSpeaker() {}, speakers: [] } })
mock.module('../utils/face.js', { namedExports: { convertFacesAndCQCode: text => [text] } })
mock.module('../utils/postprocessors/BasicProcessor.js', { namedExports: { collectProcessors: () => [] } })
mock.module('../utils/conversation.js', { namedExports: { deleteConversation() {}, getConversations() {}, getLatestMessageIdByConversationId() {} } })
mock.module('../utils/paimonFuction.js', { namedExports: {
  hidePrivacyInfo: text => text, removeCQCode: text => text, recognitionResultsByGemini() {},
  convertSentenceToArray: text => [text], extractCharacterName() {}, splitString_Enter() {}
} })
mock.module('../utils/chatCooldown.js', { defaultExport: {
  async check() { return { canChat: true } },
  async start() {},
  end() {}
} })
mock.module('../utils/localSandbox.js', { namedExports: { cleanupExpiredLocalSandboxSessions: async () => {} } })

const coreSource = fs.readFileSync(new URL('../model/core.js', import.meta.url), 'utf8')
for (const [, name, modPath] of coreSource.matchAll(/import \{ (\w+) \} from '(\.\.\/utils\/(?:tools|anythingllm)\/[^']+)'/g)) {
  if (name === 'mergeTrustedToolArgs') continue
  mock.module(modPath, { namedExports: { [name]: class { constructor() { throw new Error(`不应收集工具 ${name}`) } } } })
}

const renderCalls = []
mock.module('../utils/common.js', { namedExports: {
  completeJSON() {}, extractContentFromFile() {}, formatDate: () => '2026-12-01 10:00:00', formatDate2: () => '2026-12-01',
  generateAudio: async () => undefined, getDefaultReplySetting: () => ({}), getImageOcrText() {},
  getMasterQQ: async () => [], getUin: e => e?.self_id ?? '',
  getUserData: async () => ({}), getUserReplySetting: async () => ({}),
  isImage() {}, makeForwardMsg() {}, normalizeChatMode: mode => mode,
  parseSourceImg: async () => false, randomString() {},
  render: async (...args) => { renderCalls.push(args) },
  renderUrl() {}
} })

const subLLMCalls = []
let scriptedSubLLMReply = async () => ({ text: '{"indices":[]}' })
mock.module('../model/SubLLM.js', { namedExports: { SubLLM: class {
  constructor(opts) { this.opts = opts; subLLMCalls.push(opts) }
  async chat(input) { return scriptedSubLLMReply(this.opts, input) }
} } })

const clientCalls = []
let scriptedClientReply
for (const [modPath, name, provider] of [
  ['../utils/openai/chatgpt-api.js', 'ChatGPTAPI', 'api'],
  ['../utils/openai/responses-api.js', 'ResponsesAPI', 'responses'],
  ['../client/ClaudeAPIClient.js', 'ClaudeAPIClient', 'claude'],
  ['../client/CustomGoogleGeminiClient.js', 'CustomGoogleGeminiClient', 'gemini']
]) {
  mock.module(modPath, { namedExports: { [name]: class {
    constructor(options) { this.options = options; this.tools = [] }
    addTools(tools) { this.tools.push(...tools) }
    async sendMessage(prompt, options) {
      clientCalls.push({ provider, prompt, options: { ...options }, clientOptions: this.options })
      if (scriptedClientReply) {
        await this.options.fetch?.('https://fixture.invalid', {})
        return scriptedClientReply(this.options, options, provider)
      }
      return { text: `ok:${provider}`, id: `msg-${provider}` }
    }
  } } })
}

const Config = {
  version: '2.8.6',
  defaultProviderId: 'api-default',
  fallbackProviderId: '',
  modelProviders: {
    api: [
      { id: 'api-default', name: 'Chat默认', apiKey: 'k-api-1', openAiBaseUrl: 'https://api.example.com/v1', model: 'gpt-4o', promptPrefixOverride: '默认设定' },
      { id: 'api-backup', name: 'Chat备用', apiKey: 'k-api-2', openAiBaseUrl: 'https://api.example.com/v1', model: 'gpt-4o-mini', promptPrefixOverride: '备用设定' }
    ],
    responses: [],
    claude: [],
    gemini: [
      { id: 'gem-web', name: 'Web星璃', geminiKey: 'k-gem-1', geminiBaseUrl: 'https://gem.example.com', geminiModel: 'gemini-2.5-pro', geminiPrompt: '星璃设定' },
      { id: 'gem-backup', name: 'Gem备用', geminiKey: 'k-gem-2', geminiBaseUrl: 'https://gem.example.com', geminiModel: 'gemini-2.5-flash', geminiPrompt: '备设定' }
    ]
  },
  providerInputControls: [
    { providerId: 'gem-web', bindBotIds: ['web_adapter'], enableContextInjection: true, enableMcp: true }
  ],
  smartMode: false,
  enableMemory: false,
  enableGroupContext: false,
  enableMd: true,
  enableSuggestedResponses: false,
  enablePrivateChat: true,
  groupMerge: false,
  conversationPreserveTime: 3600,
  chatgptBlockCount: 50,
  whitelist: [],
  blacklist: [],
  blockWords: [],
  promptBlockWords: [],
  botReplyWhitelist: [],
  groupReply: { enabled: true, provider: 'current', checkIntervalSeconds: 60, groups: [{ groupId: '100', switchOn: true, enthusiasm: 50 }] },
  ScheduleTask_Tool: true,
  ScheduleTask_CronTasks: []
}
Config.getConfig = () => structuredClone(Object.fromEntries(Object.entries(Config).filter(([, v]) => typeof v !== 'function')))
Config.save = () => true
Config.commit = () => true
mock.module('../utils/config.js', { namedExports: { Config, providerDefaults: {} } })

// 内存 Redis mock（支持 get/set/del/scanIterator）
const redisStore = new Map()
const scheduledTasksQueue = []
function matchGlob(key, pattern) {
  const regex = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
  return regex.test(key)
}
globalThis.redis = {
  async get(k) { return redisStore.has(k) ? redisStore.get(k) : null },
  async set(k, v) { redisStore.set(k, String(v)) },
  async del(k) { return redisStore.delete(k) ? 1 : 0 },
  async zRemRangeByScore() { return 0 },
  async zRangeByScore() { return [...scheduledTasksQueue] },
  async zRem(k, member) {
    const idx = scheduledTasksQueue.indexOf(member)
    if (idx >= 0) scheduledTasksQueue.splice(idx, 1)
    return idx >= 0 ? 1 : 0
  },
  async *scanIterator({ MATCH = '*' } = {}) {
    for (const k of [...redisStore.keys()]) {
      if (matchGlob(k, MATCH)) yield k
    }
  }
}
globalThis.logger = { info() {}, warn() {}, error() {}, mark() {}, debug() {} }
globalThis.Bot = { uin: ['10001', 'web_adapter'] }
globalThis.segment = { at: qq => `[at:${qq}]` }

const { default: Core } = await import('../model/core.js')
const { chatgpt } = await import('../apps/chat.js')
const { ConversationManager } = await import('../model/conversation.js')
const { history: HistoryPlugin } = await import('../apps/history.js')
const { ScheduleTaskPlugin } = await import('../apps/ScheduleTaskPlugin.js')
const { buildMemoryPrompt } = await import('../utils/memory/recall.js')
const { groupReply } = await import('../utils/groupReply.js')
const { ChatGPTMarkdownHandler } = await import('../apps/md.js')
const { generateSuggestedResponse } = await import('../utils/chat.js')
const { providerConversationKey, resolveProvider } = await import('../utils/providers.js')

function resetState() {
  redisStore.clear()
  clientCalls.length = 0
  subLLMCalls.length = 0
  renderCalls.length = 0
  scriptedClientReply = undefined
  scriptedSubLLMReply = async () => ({ text: '{"indices":[]}' })
  Config.defaultProviderId = 'api-default'
  Config.fallbackProviderId = ''
  Config.enableSuggestedResponses = false
  Config.enableMd = true
  Config.ScheduleTask_CronTasks = []
}

test('主对话 abstractChat 与 Core.sendMessage 缺省 use 均按账号绑定路由并写入 e.modelProviderId', async () => {
  resetState()
  const replies = []
  const eWeb = {
    self_id: 'web_adapter',
    user_id: 'web_u1',
    isGroup: false,
    isPrivate: true,
    isMaster: true,
    msg: '你好',
    sender: { user_id: 'web_u1', nickname: 'Web用户' },
    reply: async msg => { replies.push(msg) }
  }
  const app = new chatgpt(eWeb)
  app.e = eWeb
  app.reply = eWeb.reply
  await app.abstractChat(eWeb, '你好')
  assert.equal(eWeb.modelProviderId, 'gem-web')
  assert.equal(clientCalls.length, 1)
  assert.equal(clientCalls[0].provider, 'gemini')

  // Core.sendMessage 未显式传入 use 时同样命中账号绑定
  clientCalls.length = 0
  const eDirect = { self_id: 'web_adapter', user_id: 'web_u1', sender: { user_id: 'web_u1' }, reply: async () => {} }
  const res = await Core.sendMessage('直连测试', {}, undefined, eDirect)
  assert.equal(res.actualProviderId, 'gem-web')
  assert.equal(clientCalls[0].provider, 'gemini')
})

test('Core.sendMessage 失败回退边界：账号绑定或显式指定的非默认条目不走全局回退，仅全局默认启用并严格校验', async () => {
  resetState()
  const makeEvent = selfId => ({ self_id: selfId, user_id: 'u1', sender: { user_id: 'u1' }, reply: async () => {} })

  // 1. 绑定条目(gem-web) + 跨协议全局回退(api-backup) -> 不走全局回退，不抛错
  Config.fallbackProviderId = 'api-backup'
  const okCross = await Core.sendMessage('跨协议不报错', {}, 'gem-web', makeEvent('web_adapter'), { allowFallback: true })
  assert.equal(okCross.actualProviderId, 'gem-web')

  // 2. 绑定条目(gem-web) + 同 ID 全局回退(gem-web) -> 不走全局回退，不抛错
  Config.fallbackProviderId = 'gem-web'
  const okSame = await Core.sendMessage('同ID不报错', {}, 'gem-web', makeEvent('web_adapter'), { allowFallback: true })
  assert.equal(okSame.actualProviderId, 'gem-web')

  // 3. 绑定条目(gem-web) + 同协议不同 ID 全局回退(gem-backup) -> 主失败仅本条目重试一次，不切全局备用
  Config.fallbackProviderId = 'gem-backup'
  let attempts = 0
  scriptedClientReply = async (clientOpts) => {
    attempts++
    if (clientOpts.key === 'k-gem-1') throw new Error('主条目临时故障')
    return { text: '备用成功', id: 'msg-bak' }
  }
  await assert.rejects(
    () => Core.sendMessage('绑定不走全局回退', {}, 'gem-web', makeEvent('web_adapter'), { allowFallback: true }),
    /主条目临时故障/
  )
  assert.equal(attempts, 2) // 仅本条目首次 + 重试 1 次，不切 gem-backup

  // 4. 命中全局默认条目(api-default) + 同协议全局回退(api-backup) -> 正常回退备用
  Config.fallbackProviderId = 'api-backup'
  attempts = 0
  scriptedClientReply = async (clientOpts) => {
    attempts++
    if (clientOpts.apiKey === 'k-api-1') throw new Error('默认主条目临时故障')
    return { text: '默认备用成功', id: 'msg-api-bak' }
  }
  const defaultFallbackRes = await Core.sendMessage('默认触发回退', {}, 'api-default', makeEvent('10001'), { allowFallback: true })
  assert.equal(defaultFallbackRes.actualProviderId, 'api-backup')
  assert.equal(attempts, 3) // 主 2 次 + 备 1 次

  // 5. 命中全局默认条目(api-default) + 跨协议全局回退(gem-backup) -> 保持抛出不匹配错误
  Config.fallbackProviderId = 'gem-backup'
  scriptedClientReply = undefined
  await assert.rejects(
    () => Core.sendMessage('默认跨协议报错', {}, 'api-default', makeEvent('10001'), { allowFallback: true }),
    /失败回退配置与主模型不匹配/
  )
})

test('5 处按账号隔离会话指令仅读写当前命中提供商，#结束全部对话 保持清理全部提供商', async () => {
  resetState()
  const apiRow = resolveProvider('api-default')
  const gemRow = resolveProvider('gem-web')
  const apiKeyU1 = providerConversationKey(apiRow, 'u1')
  const gemKeyU1 = providerConversationKey(gemRow, 'u1')
  const gemKeyU2 = providerConversationKey(gemRow, 'u2')

  const seed = () => {
    redisStore.set(apiKeyU1, JSON.stringify({
      ctime: 't0', utime: 't1', num: 2, sender: { nickname: 'API用户' },
      messages: [
        { role: 'user', content: 'api-q1' }, { role: 'assistant', content: 'api-a1' },
        { role: 'user', content: 'api-q2' }, { role: 'assistant', content: 'api-a2' }
      ]
    }))
    redisStore.set(gemKeyU1, JSON.stringify({
      ctime: 't0', utime: 't1', num: 2, sender: { nickname: 'Web用户' },
      replyTimestamps: [1764500001000, 1764500002000],
      messages: [
        { role: 'user', content: 'gem-q1' }, { role: 'assistant', content: 'gem-a1' },
        { role: 'user', content: 'gem-q2' }, { role: 'assistant', content: 'gem-a2' }
      ]
    }))
    redisStore.set(gemKeyU2, JSON.stringify({
      ctime: 't0', utime: 't1', num: 1, sender: { nickname: 'Web好友' },
      messages: [{ role: 'user', content: 'u2-q1' }, { role: 'assistant', content: 'u2-a1' }]
    }))
  }

  // 1) #chatgpt清除前x条对话
  seed()
  const replies = []
  const eWeb = {
    self_id: 'web_adapter', user_id: 'u1', isGroup: false, isMaster: true,
    msg: '#chatgpt清除前1条对话', sender: { user_id: 'u1', nickname: 'Web用户' },
    message: [], bot: { nickname: '星璃' }, reply: async m => replies.push(m)
  }
  const app = new chatgpt(eWeb)
  app.e = eWeb
  app.reply = eWeb.reply
  await app.clearContextByCount(eWeb)
  const gemAfterClear = JSON.parse(redisStore.get(gemKeyU1))
  assert.equal(gemAfterClear.messages.length, 2, '应只清除绑定条目 gem-web 的最近 1 轮')
  assert.deepEqual(gemAfterClear.replyTimestamps, [1764500001000], 'clearContextByCount 应同步裁剪 replyTimestamps')
  assert.equal(JSON.parse(redisStore.get(apiKeyU1)).messages.length, 4, '不得误伤全局默认 api-default 的记录')

  // 2) #chatgpt对话列表
  replies.length = 0
  await app.getAllConversations(eWeb)
  assert.match(replies[0], /Web用户/)
  assert.doesNotMatch(replies[0], /API用户/)

  // 3) #chatgpt加入对话（过滤 @bot 且目标无会话时不写入 null）
  replies.length = 0
  const eJoin = { ...eWeb, message: [{ type: 'at', qq: 'web_adapter', text: '@星璃' }, { type: 'at', qq: 'u2', text: '@Web好友' }] }
  await app.joinConversation(eJoin)
  assert.equal(JSON.parse(redisStore.get(gemKeyU1)).sender.nickname, 'Web好友')
  assert.equal(JSON.parse(redisStore.get(apiKeyU1)).sender.nickname, 'API用户')

  replies.length = 0
  const eJoinMissing = { ...eWeb, message: [{ type: 'at', qq: 'nobody', text: '@路人' }] }
  await app.joinConversation(eJoinMissing)
  assert.match(replies[0], /没有可加入的对话/)
  assert.equal(JSON.parse(redisStore.get(gemKeyU1)).sender.nickname, 'Web好友', '目标无会话时不得覆盖原记录为 null')

  // 4) #chatgpt(导出)聊天记录
  seed()
  renderCalls.length = 0
  const hist = new HistoryPlugin(eWeb)
  await hist.history(eWeb)
  assert.equal(renderCalls.length, 1)
  assert.equal(renderCalls[0][3].chat[0].prompt, 'gem-q1')

  // 5) #结束对话
  seed()
  replies.length = 0
  const mgr = new ConversationManager()
  await mgr.endConversation.call({ reply: eWeb.reply }, eWeb)
  assert.equal(redisStore.has(gemKeyU1), false, '绑定条目会话应被删除')
  assert.equal(redisStore.has(apiKeyU1), true, '全局默认条目会话不得被误删')

  // 6) #结束全部对话：all === false 仅清绑定条目；含「全部」清全部提供商
  seed()
  await mgr.endAllConversations.call({ reply: eWeb.reply }, { ...eWeb, msg: '#结束对话' })
  assert.equal(redisStore.has(gemKeyU1), false)
  assert.equal(redisStore.has(gemKeyU2), false)
  assert.equal(redisStore.has(apiKeyU1), true)

  seed()
  await mgr.endAllConversations.call({ reply: eWeb.reply }, { ...eWeb, msg: '#结束全部对话' })
  assert.equal(redisStore.has(gemKeyU1), false)
  assert.equal(redisStore.has(gemKeyU2), false)
  assert.equal(redisStore.has(apiKeyU1), false)
})

test('5 处非指令 current / 事件链路跟随当前账号命中的提供商', async () => {
  resetState()

  // 1) 记忆 V2 LLM 召回（memoryRecallProvider === 'current'）
  subLLMCalls.length = 0
  await buildMemoryPrompt(
    { self_id: 'web_adapter', user_id: 'u1' },
    '查询记忆',
    {
      store: { async listRecallCandidates() { return [{ id: 'm1', scope: 'user', ownerId: 'u1', factKey: 'pref', factValue: 'tea', text: '爱喝茶', importance: 0.9 }] } },
      config: { memoryContextLimit: 5, memoryRecallProvider: 'current' }
    }
  )
  assert.equal(subLLMCalls[0]?.provider, 'gem-web')

  // 2) Markdown 尾部模型展示（apps/md.js）
  const mdPlugin = new ChatGPTMarkdownHandler()
  const mdByProviderId = await mdPlugin.mdHandler(
    { self_id: '10001' },
    { content: '正文', prompt: '你好', use: 'gemini', providerId: 'gem-web' }
  )
  assert.match(mdByProviderId, /Gemini - Web星璃 \/ gemini-2\.5-pro/)
  const mdByEvent = await mdPlugin.mdHandler(
    { self_id: 'web_adapter' },
    { content: '正文', prompt: '你好', use: 'gemini' }
  )
  assert.match(mdByEvent, /Gemini - Web星璃 \/ gemini-2\.5-pro/)
  const mdByDeletedId = await mdPlugin.mdHandler(
    { self_id: 'web_adapter' },
    { content: '正文', prompt: '你好', use: 'gemini', providerId: 'deleted-id' }
  )
  assert.match(mdByDeletedId, /Gemini - Web星璃 \/ gemini-2\.5-pro/)

  // 3) 回复建议生成（utils/chat.js）
  subLLMCalls.length = 0
  scriptedSubLLMReply = async () => ({ text: '问题1\n问题2\n问题3' })
  const suggested = await generateSuggestedResponse([{ role: 'user', content: 'hi' }], 'gem-web')
  assert.equal(suggested, '问题1\n问题2\n问题3')
  assert.equal(subLLMCalls[0]?.provider, 'gem-web')

  // 4) 定时任务与循环任务（ScheduleTaskPlugin checkAndExecuteTasks / checkCronTasks）携带 self_id 走绑定提供商，且单个任务默认提供商缺失不中断后续任务
  const origAbstractChat = chatgpt.prototype.abstractChat
  const scheduledCalls = []
  chatgpt.prototype.abstractChat = async function (mockE, msg, use) {
    scheduledCalls.push({ self_id: mockE.self_id, use })
  }
  try {
    scheduledTasksQueue.length = 0
    Config.defaultProviderId = 'deleted-default'
    scheduledTasksQueue.push(
      JSON.stringify({
        taskId: 't0', bot_id: 'unbound_bot', user_id: 'u0', isGroup: false, isMaster: true,
        nickname: '未绑定', content: '应降级给 abstractChat 处理而不中断循环'
      }),
      JSON.stringify({
        taskId: 't1', bot_id: 'web_adapter', user_id: 'u1', isGroup: false, isMaster: true,
        nickname: '测试', content: '提醒喝水'
      })
    )
    Config.ScheduleTask_CronTasks = [{
      taskId: 'cron-1', cronExpression: '* * * * *', bot_id: 'web_adapter', user_id: 'u1',
      isGroup: false, isMaster: true, nickname: '测试', content: '循环提醒'
    }]
    const sched = new ScheduleTaskPlugin()
    await sched.checkAndExecuteTasks()
    assert.equal(scheduledCalls.length, 3)
    assert.equal(scheduledCalls[0].use, undefined)
    assert.equal(scheduledCalls[1].use, 'gem-web')
    assert.equal(scheduledCalls[2].use, 'gem-web')
  } finally {
    Config.defaultProviderId = 'api-default'
    chatgpt.prototype.abstractChat = origAbstractChat
  }

  // 5) 非 Chat API 绑定端（Gemini）开启 enableSuggestedResponses 时，abstractChat 端到端触发回复建议并透传绑定 providerId
  subLLMCalls.length = 0
  Config.enableSuggestedResponses = true
  scriptedSubLLMReply = async () => ({ text: '建议1\n建议2\n建议3' })
  const eSuggest = {
    self_id: 'web_adapter', user_id: 'u-sug', isGroup: false, isPrivate: true, isMaster: true,
    msg: '聊聊', sender: { user_id: 'u-sug', nickname: 'Web用户' }, reply: async () => {}
  }
  const suggestApp = new chatgpt(eSuggest)
  suggestApp.e = eSuggest
  suggestApp.reply = eSuggest.reply
  await suggestApp.abstractChat(eSuggest, '聊聊')
  assert.equal(subLLMCalls.some(c => c.provider === 'gem-web'), true, '非 Chat API 绑定端也应以绑定条目触发回复建议')
  Config.enableSuggestedResponses = false
})

test('群聊自主回复判断（groupReply.provider === current）按群上下文 self_id 解析绑定提供商', async t => {
  resetState()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 })
  subLLMCalls.length = 0
  scriptedSubLLMReply = async () => ({ text: '{"confidence":0,"candidate":"c1"}' })
  Config.groupReply = {
    enabled: true,
    provider: 'current',
    groups: [{ groupId: '100', switchOn: true, debounceSeconds: 60, enthusiasm: 50 }]
  }
  const groupEvent = {
    self_id: 'web_adapter',
    group_id: '100',
    user_id: '2001',
    message_id: 'm2',
    isGroup: true,
    isMaster: false,
    raw_message: '测试自主回复',
    msg: '测试自主回复',
    sender: { user_id: '2001', nickname: '群友' },
    message: [{ type: 'text', text: '测试自主回复' }],
    reply: async () => {}
  }
  groupReply.observe(groupEvent)
  t.mock.timers.tick(60000)
  await delay(20)
  for (let i = 0; i < 10; i++) await setImmediate()
  assert.equal(subLLMCalls.length >= 1, true, '应触发 SubLLM 判断调用')
  assert.equal(subLLMCalls[0].provider, 'gem-web')
})
