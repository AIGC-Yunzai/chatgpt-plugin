import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createToolForwardMock } from './fixtures/toolForwardMock.mjs'

let respond
const requests = []

class FixtureTool {
  name = 'lookup'
  function() { return { name: this.name, description: '内置测试工具', parameters: { type: 'object', properties: {} } } }
  async func() { return '内置工具完成' }
}

const coreSource = fs.readFileSync(new URL('../model/core.js', import.meta.url), 'utf8')
for (const [, name, path] of coreSource.matchAll(/import \{ (\w+) \} from '(\.\.\/utils\/(?:tools|anythingllm)\/[^']+)'/g)) {
  if (name !== 'mergeTrustedToolArgs') mock.module(path, { namedExports: { [name]: FixtureTool } })
}
mock.module('../utils/common.js', { namedExports: {
  extractContentFromFile() {}, formatDate: () => '现在', parseSourceImg() {}, getMasterQQ: async () => [],
  getUin: e => e.self_id, getUserData: async () => ({}), normalizeChatMode: mode => mode, makeForwardMsg() {}
} })
mock.module('../../../lib/common/common.js', { defaultExport: { sleep: async () => {} } })
mock.module('../utils/mcp.js', { defaultExport: { getTools: () => [{
  name: 'mcp_echo',
  isMcpTool: true,
  function() { return { name: 'mcp_echo', description: 'MCP 测试工具', parameters: { type: 'object', properties: {} } } },
  async func() { return 'MCP 完成' }
}] } })
mock.module('../utils/paimonFuction.js', { namedExports: { splitString_Enter() {} } })
mock.module('../utils/face.js', { namedExports: { convertFacesAndCQCode: text => [text] } })
const toolForwardMock = createToolForwardMock()
mock.module('../utils/toolForward.js', { namedExports: toolForwardMock.namedExports })
mock.module('../utils/hostedTools.js', { namedExports: { getEnabledHostedBuiltinTools: () => [] } })
mock.module('../utils/proxy.js', { namedExports: { newFetch: async (url, options) => {
  const body = JSON.parse(options.body)
  requests.push({ url: String(url), body })
  const res = respond(body, requests.length)
  if (res instanceof Error) throw res
  return Response.json(res)
} } })
const quotedImageModule = await import('../utils/quotedImage.js')
mock.module('../utils/quotedImage.js', { namedExports: {
  ...quotedImageModule,
  loadQuotedImages: async () => ({ medias: [], failed: 0 })
} })

globalThis.logger = { info() {}, debug() {}, warn() {}, error() {}, mark() {} }
globalThis.redis = { get: async () => null }

const { Config, providerDefaults } = await import('../utils/config.js')
const baseSnapshot = structuredClone(Config.getConfig())
const { default: core } = await import('../model/core.js')
const event = { isGroup: false, self_id: '999', user_id: '123', sender: { user_id: '123', role: 'member' }, reply: async () => {} }
core.reply = event.reply

const HOOK_TEXT = '【测试上下文注入内容】'

function makeProviders() {
  return {
    api: [
      { ...providerDefaults.api, id: 'api-on', name: 'API开', apiKey: 'k', openAiBaseUrl: 'https://api.example.com/v1', model: 'gpt-4o', apiStream: false },
      { ...providerDefaults.api, id: 'api-off', name: 'API关', apiKey: 'k', openAiBaseUrl: 'https://api.example.com/v1', model: 'gpt-4o', apiStream: false }
    ],
    responses: [
      { ...providerDefaults.responses, id: 'resp-on', name: 'Resp开', responsesApiKey: 'k', responsesApiBaseUrl: 'https://resp.example.com/v1', responsesModel: 'gpt-5-mini' },
      { ...providerDefaults.responses, id: 'resp-off', name: 'Resp关', responsesApiKey: 'k', responsesApiBaseUrl: 'https://resp.example.com/v1', responsesModel: 'gpt-5-mini' }
    ],
    claude: [
      { ...providerDefaults.claude, id: 'claude-on', name: 'Claude开', claudeApiKey: 'k', claudeApiBaseUrl: 'https://claude.example.com', claudeApiModel: 'claude-3-7-sonnet' },
      { ...providerDefaults.claude, id: 'claude-off', name: 'Claude关', claudeApiKey: 'k', claudeApiBaseUrl: 'https://claude.example.com', claudeApiModel: 'claude-3-7-sonnet' }
    ],
    gemini: [
      { ...providerDefaults.gemini, id: 'gemini-on', name: 'Gemini开', geminiKey: 'k', geminiBaseUrl: 'https://gemini.example.com', geminiModel: 'gemini-2.5-pro', geminiEnableGoogleSearch: false, geminiEnableCodeExecution: false, geminiReplyChannelMode: 'off' },
      { ...providerDefaults.gemini, id: 'gemini-off', name: 'Gemini关', geminiKey: 'k', geminiBaseUrl: 'https://gemini.example.com', geminiModel: 'gemini-2.5-pro', geminiEnableGoogleSearch: false, geminiEnableCodeExecution: false, geminiReplyChannelMode: 'off' },
      { ...providerDefaults.gemini, id: 'gemini-rc-off', name: 'Gemini协议关注入', geminiKey: 'k', geminiBaseUrl: 'https://gemini.example.com', geminiModel: 'gemini-2.5-pro', geminiEnableGoogleSearch: false, geminiEnableCodeExecution: false, geminiReplyChannelMode: 'meow' }
    ]
  }
}

function makeSource(overrides = {}) {
  return {
    ...structuredClone(baseSnapshot),
    providerConfigVersion: 1,
    modelProviders: makeProviders(),
    providerInputControls: [
      { providerId: 'api-off', bindBotIds: [], enableContextInjection: false, enableMcp: true },
      { providerId: 'resp-off', bindBotIds: [], enableContextInjection: false, enableMcp: true },
      { providerId: 'claude-off', bindBotIds: [], enableContextInjection: false, enableMcp: true },
      { providerId: 'gemini-on', bindBotIds: [], enableContextInjection: true, enableMcp: true },
      { providerId: 'gemini-off', bindBotIds: [], enableContextInjection: false, enableMcp: true },
      { providerId: 'gemini-rc-off', bindBotIds: [], enableContextInjection: false, enableMcp: true }
    ],
    defaultProviderId: 'gemini-on',
    fallbackProviderId: '',
    smartMode: true,
    enableMcp: true,
    enableHooks: true,
    hookServers: JSON.stringify([{ enabled: true, url: 'http://hook.test/breath', when: 'turn' }]),
    enableGroupContext: false,
    ...overrides
  }
}

function stubHookFetch(t) {
  let calls = 0
  const prevFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url) === 'http://hook.test/breath') {
      calls += 1
      return new Response(HOOK_TEXT, { status: 200 })
    }
    throw new Error(`unexpected fetch: ${url}`)
  }
  t.after(() => { globalThis.fetch = prevFetch })
  return { get calls() { return calls }, reset() { calls = 0 } }
}

const okApi = () => ({ id: 'm1', choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })
const okResp = () => ({ id: 'r1', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }] })
const okClaude = () => ({ id: 'c1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' })
const okGemini = () => ({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] })
const okGeminiRc = () => ({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'soliumbra_reply', args: { game_content: 'ok', thinking_process: 't' } } }] }, finishReason: 'STOP' }] })

test('4 类提供商各自遵循 enableContextInjection，关闭时不发 HTTP 也不注入，开启时照常注入', async t => {
  const hook = stubHookFetch(t)
  const source = makeSource()

  const cases = [
    { on: 'api-on', off: 'api-off', res: okApi, text: body => body.messages.find(m => m.role === 'system')?.content || '' },
    { on: 'resp-on', off: 'resp-off', res: okResp, text: body => body.instructions || '' },
    { on: 'claude-on', off: 'claude-off', res: okClaude, text: body => typeof body.system === 'string' ? body.system : JSON.stringify(body.system) },
    { on: 'gemini-on', off: 'gemini-off', res: okGemini, text: body => JSON.stringify(body.contents), systemText: body => JSON.stringify(body.system_instruction) }
  ]

  for (const item of cases) {
    requests.length = 0
    hook.reset()
    respond = item.res
    await core.sendMessage('你好', {}, item.on, event, { providerSource: source })
    assert.equal(hook.calls, 1, `${item.on} 开启时应拉取 1 次 hook`)
    assert.ok(item.text(requests[0].body).includes(HOOK_TEXT), `${item.on} 应注入上下文`)
    if (item.systemText) {
      assert.ok(!item.systemText(requests[0].body).includes(HOOK_TEXT), `${item.on} 注入应下沉至尾部动态上下文而非 system_instruction`)
    }

    requests.length = 0
    hook.reset()
    await core.sendMessage('你好', {}, item.off, event, { providerSource: source })
    assert.equal(hook.calls, 0, `${item.off} 关闭时不应发 HTTP 请求`)
    assert.ok(!item.text(requests[0].body).includes(HOOK_TEXT), `${item.off} 不应注入上下文`)
  }
})

test('Gemini 关闭上下文注入时，回复通道协议、MCP 工具与内置工具不受影响', async t => {
  const hook = stubHookFetch(t)
  requests.length = 0
  respond = okGeminiRc
  await core.sendMessage('你好', {}, 'gemini-rc-off', event, { providerSource: makeSource() })

  assert.equal(hook.calls, 0)
  const body = requests[0].body
  assert.ok(!JSON.stringify(body).includes(HOOK_TEXT))
  const toolNames = (body.tools || []).flatMap(x => x.functionDeclarations || []).map(f => f.name)
  assert.ok(toolNames.includes('soliumbra_reply'), '回复通道终结工具应保留')
  assert.ok(toolNames.includes('mcp_echo'), 'MCP 工具应保留')
  assert.ok(toolNames.includes('lookup'), '内置工具应保留')
})

test('全局 enableHooks 关闭时，即使条目 enableContextInjection 为 true 也不拉取不注入', async t => {
  const hook = stubHookFetch(t)
  requests.length = 0
  respond = okGemini
  await core.sendMessage('你好', {}, 'gemini-on', event, { providerSource: makeSource({ enableHooks: false }) })
  assert.equal(hook.calls, 0)
  assert.ok(!JSON.stringify(requests[0].body).includes(HOOK_TEXT))
})

test('主备回退各自遵循自身 enableContextInjection（API 与 Gemini 的主关备开 / 主开备关均不串用）', async t => {
  const hook = stubHookFetch(t)

  // 1. API：主关 -> 备开（主尝试 2 次均不拉取，回退到备时拉取 1 次并注入）
  requests.length = 0
  hook.reset()
  respond = (_body, n) => n <= 2 ? new Error('500 fail') : okApi()
  await core.sendMessage('你好', {}, 'api-off', event, {
    allowFallback: true,
    providerSource: makeSource({ defaultProviderId: 'api-off', fallbackProviderId: 'api-on' })
  })
  assert.equal(requests.length, 3)
  assert.equal(hook.calls, 1)
  assert.ok(!requests[0].body.messages.find(m => m.role === 'system').content.includes(HOOK_TEXT))
  assert.ok(!requests[1].body.messages.find(m => m.role === 'system').content.includes(HOOK_TEXT))
  assert.ok(requests[2].body.messages.find(m => m.role === 'system').content.includes(HOOK_TEXT))

  // 2. API：主开 -> 备关（主尝试 1 次拉取并复用缓存 2 次，回退到备时不携带注入文本）
  requests.length = 0
  hook.reset()
  respond = (_body, n) => n <= 2 ? new Error('500 fail') : okApi()
  await core.sendMessage('你好', {}, 'api-on', event, {
    allowFallback: true,
    providerSource: makeSource({ defaultProviderId: 'api-on', fallbackProviderId: 'api-off' })
  })
  assert.equal(requests.length, 3)
  assert.equal(hook.calls, 1)
  assert.ok(requests[0].body.messages.find(m => m.role === 'system').content.includes(HOOK_TEXT))
  assert.ok(requests[1].body.messages.find(m => m.role === 'system').content.includes(HOOK_TEXT))
  assert.ok(!requests[2].body.messages.find(m => m.role === 'system').content.includes(HOOK_TEXT))

  // 3. Claude：主开 -> 备关（同样不经由 prepared.system 泄漏注入文本）
  requests.length = 0
  hook.reset()
  respond = (_body, n) => n <= 2 ? new Error('500 fail') : okClaude()
  await core.sendMessage('你好', {}, 'claude-on', event, {
    allowFallback: true,
    providerSource: makeSource({ defaultProviderId: 'claude-on', fallbackProviderId: 'claude-off' })
  })
  assert.equal(requests.length, 3)
  assert.equal(hook.calls, 1)
  assert.ok(JSON.stringify(requests[0].body.system).includes(HOOK_TEXT))
  assert.ok(!JSON.stringify(requests[2].body.system).includes(HOOK_TEXT))

  // 4. Gemini：主关 -> 备开（备开时上下文注入下沉至尾部动态上下文，不进入 system_instruction）
  requests.length = 0
  hook.reset()
  respond = (_body, n) => n <= 2 ? new Error('500 fail') : okGemini()
  await core.sendMessage('你好', {}, 'gemini-off', event, {
    allowFallback: true,
    providerSource: makeSource({ defaultProviderId: 'gemini-off', fallbackProviderId: 'gemini-on' })
  })
  assert.equal(requests.length, 3)
  assert.equal(hook.calls, 1)
  assert.ok(!JSON.stringify(requests[0].body).includes(HOOK_TEXT))
  assert.ok(!JSON.stringify(requests[2].body.system_instruction).includes(HOOK_TEXT))
  assert.ok(JSON.stringify(requests[2].body.contents).includes(HOOK_TEXT))

  // 5. Responses：主开 -> 备关（同样不经由 prepared.system 泄漏注入文本）
  requests.length = 0
  hook.reset()
  respond = (_body, n) => n <= 2 ? new Error('500 fail') : okResp()
  await core.sendMessage('你好', {}, 'resp-on', event, {
    allowFallback: true,
    providerSource: makeSource({ defaultProviderId: 'resp-on', fallbackProviderId: 'resp-off' })
  })
  assert.equal(requests.length, 3)
  assert.equal(hook.calls, 1)
  assert.ok((requests[0].body.instructions || '').includes(HOOK_TEXT))
  assert.ok(!(requests[2].body.instructions || '').includes(HOOK_TEXT))
})
