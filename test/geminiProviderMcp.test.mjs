import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createToolForwardMock } from './fixtures/toolForwardMock.mjs'

let mockMcpTools = []
let respond
const requests = []

class FixtureTool {
  name = 'lookup'
  function() { return { name: this.name, description: '内置测试工具', parameters: { type: 'object', properties: {} } } }
  async func() { return '内置工具完成' }
}

function makeMockMcpTool(name = 'mcp_memory_read') {
  return {
    name,
    isMcpTool: true,
    function() { return { name, description: 'MCP 测试工具', parameters: { type: 'object', properties: {} } } },
    async func() { return 'MCP 完成' }
  }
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
mock.module('../utils/mcp.js', { defaultExport: { getTools: () => mockMcpTools } })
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

function makeProviders() {
  return {
    api: [
      {
        ...providerDefaults.api,
        id: 'api-main',
        name: 'API 主条目',
        apiKey: 'fixture-key',
        openAiBaseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o-mini',
        apiStream: false
      },
      {
        ...providerDefaults.api,
        id: 'api-off',
        name: 'API 关 MCP',
        apiKey: 'fixture-key',
        openAiBaseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o-mini',
        apiStream: false
      }
    ],
    responses: [
      {
        ...providerDefaults.responses,
        id: 'responses-main',
        name: 'Responses 主条目',
        responsesApiKey: 'fixture-key',
        responsesApiBaseUrl: 'https://responses.example.com/v1',
        responsesModel: 'gpt-5-mini'
      },
      {
        ...providerDefaults.responses,
        id: 'responses-off',
        name: 'Responses 关 MCP',
        responsesApiKey: 'fixture-key',
        responsesApiBaseUrl: 'https://responses.example.com/v1',
        responsesModel: 'gpt-5-mini'
      }
    ],
    claude: [
      {
        ...providerDefaults.claude,
        id: 'claude-main',
        name: 'Claude 主条目',
        claudeApiKey: 'fixture-key',
        claudeApiBaseUrl: 'https://claude.example.com',
        claudeApiModel: 'claude-3-7-sonnet'
      },
      {
        ...providerDefaults.claude,
        id: 'claude-off',
        name: 'Claude 关 MCP',
        claudeApiKey: 'fixture-key',
        claudeApiBaseUrl: 'https://claude.example.com',
        claudeApiModel: 'claude-3-7-sonnet'
      }
    ],
    gemini: [
      {
        ...providerDefaults.gemini,
        id: 'gemini-on',
        name: 'Gemini 开 MCP',
        geminiKey: 'fixture-key',
        geminiBaseUrl: 'https://gemini.example.com',
        geminiModel: 'gemini-2.5-pro',
        geminiEnableGoogleSearch: false,
        geminiEnableCodeExecution: false,
        geminiReplyChannelMode: 'off'
      },
      {
        ...providerDefaults.gemini,
        id: 'gemini-off',
        name: 'Gemini 关 MCP',
        geminiKey: 'fixture-key',
        geminiBaseUrl: 'https://gemini.example.com',
        geminiModel: 'gemini-2.5-flash',
        geminiEnableGoogleSearch: false,
        geminiEnableCodeExecution: false,
        geminiReplyChannelMode: 'off'
      },
      {
        ...providerDefaults.gemini,
        id: 'gemini-off-rc',
        name: 'Gemini 关 MCP + 回复通道',
        geminiKey: 'fixture-key',
        geminiBaseUrl: 'https://gemini.example.com',
        geminiModel: 'gemini-2.5-pro',
        geminiEnableGoogleSearch: false,
        geminiEnableCodeExecution: false,
        geminiReplyChannelMode: 'neutral'
      }
    ]
  }
}

function makeSource(overrides = {}) {
  return {
    ...structuredClone(baseSnapshot),
    smartMode: true,
    debug: false,
    enableGroupContext: false,
    enableMcp: true,
    enableHooks: false,
    hookServers: '[]',
    enableDefaultMessageTriggerTool: false,
    chatgptBlockCount: 50,
    llm_maxToolRounds: 3,
    enableForceToolKeywords: false,
    modelProviders: makeProviders(),
    providerInputControls: [
      { providerId: 'api-off', bindBotIds: [], enableContextInjection: true, enableMcp: false },
      { providerId: 'responses-off', bindBotIds: [], enableContextInjection: true, enableMcp: false },
      { providerId: 'claude-off', bindBotIds: [], enableContextInjection: true, enableMcp: false },
      { providerId: 'gemini-on', bindBotIds: [], enableContextInjection: true, enableMcp: true },
      { providerId: 'gemini-off', bindBotIds: [], enableContextInjection: true, enableMcp: false },
      { providerId: 'gemini-off-rc', bindBotIds: [], enableContextInjection: true, enableMcp: false }
    ],
    defaultProviderId: 'gemini-on',
    fallbackProviderId: '',
    ...overrides
  }
}

function geminiToolNames(body) {
  return (body.tools || []).flatMap(entry => (entry.functionDeclarations || []).map(decl => decl.name))
}

function geminiTextResponse(text = '收到') {
  return { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } }] }
}

function resetGlobalConfig(t, overrides = {}) {
  const prev = structuredClone(Config.getConfig())
  Object.assign(Config.getConfig(), makeSource(overrides))
  t.after(() => {
    Object.assign(Config.getConfig(), prev)
  })
}

test('全局 enableMcp 开启时：Gemini 条目开 MCP 携带 MCP 与内置工具，关 MCP 仅保留内置工具', async t => {
  resetGlobalConfig(t, { enableMcp: true, smartMode: true })
  mockMcpTools = [makeMockMcpTool('mcp_memory_read')]
  requests.length = 0
  respond = () => geminiTextResponse('好的')

  const source = makeSource({ enableMcp: true, smartMode: true })
  await core.sendMessage('你好', { messages: [] }, 'gemini-on', event, { providerSource: source })
  await core.sendMessage('你好', { messages: [] }, 'gemini-off', event, { providerSource: source })

  assert.equal(requests.length, 2)
  const onTools = geminiToolNames(requests[0].body)
  const offTools = geminiToolNames(requests[1].body)
  assert.ok(onTools.includes('lookup'), '开启条目应保留内置工具')
  assert.ok(onTools.includes('mcp_memory_read'), '开启条目应携带 MCP 工具')
  assert.ok(offTools.includes('lookup'), '关闭条目仍应保留内置工具')
  assert.equal(offTools.includes('mcp_memory_read'), false, '关闭条目不应携带 MCP 工具')
})

test('全局与条目均开启但已连接 MCP 工具为空时，正常仅保留内置工具且不报错', async t => {
  resetGlobalConfig(t, { enableMcp: true, smartMode: true })
  mockMcpTools = []
  requests.length = 0
  respond = () => geminiTextResponse('空 MCP 正常')

  const res = await core.sendMessage('你好', { messages: [] }, 'gemini-on', event, { providerSource: makeSource() })
  assert.equal(res.text, '空 MCP 正常')
  const tools = geminiToolNames(requests[0].body)
  assert.ok(tools.includes('lookup'))
  assert.equal(tools.includes('mcp_memory_read'), false)
})

test('Gemini 条目关闭 MCP 时，回复通道协议与上下文注入均正常工作且不暴露 MCP 工具', async t => {
  resetGlobalConfig(t, { enableMcp: true, smartMode: true })
  mockMcpTools = [makeMockMcpTool('mcp_memory_read')]
  requests.length = 0
  const origFetch = globalThis.fetch
  let hookCalls = 0
  globalThis.fetch = async (url) => {
    if (String(url).includes('hook.example.com')) {
      hookCalls++
      return Response.json({ hookSpecificOutput: { additionalContext: '【上下文注入片段：此刻在线】' } })
    }
    throw new Error(`unexpected global fetch: ${url}`)
  }
  t.after(() => { globalThis.fetch = origFetch })

  respond = () => ({
    candidates: [{
      finishReason: 'STOP',
      content: {
        role: 'model',
        parts: [{
          functionCall: {
            name: 'soliumbra_reply',
            args: { think_nya: '静默思考', game_content: '回复通道正文' }
          },
          thoughtSignature: 'skip_thought_signature_validator'
        }]
      }
    }]
  })

  const source = makeSource({
    enableMcp: true,
    smartMode: true,
    enableHooks: true,
    hookServers: JSON.stringify([{
      name: 'test-hook',
      enabled: true,
      url: 'https://hook.example.com/inject',
      mode: 'every',
      timeoutMs: 2000,
      maxChars: 1000
    }])
  })

  const res = await core.sendMessage('打个招呼', { messages: [] }, 'gemini-off-rc', event, { providerSource: source })
  assert.equal(res.text, '回复通道正文')
  assert.equal(hookCalls, 1)
  assert.equal(requests.length, 1)

  const tools = geminiToolNames(requests[0].body)
  assert.ok(tools.includes('lookup'), '应保留内置工具')
  assert.ok(tools.includes('soliumbra_reply'), '应保留终结回复工具')
  assert.ok(tools.includes('context'), '应保留回复通道上下文工具')
  assert.equal(tools.includes('mcp_memory_read'), false, '不应暴露 MCP 工具')
  assert.match(JSON.stringify(requests[0].body.contents), /上下文注入片段：此刻在线/, '上下文注入应落入末尾同步节点')
})

test('全局 enableMcp 关闭（含仅在 providerSource 快照中关闭）时，即使 Gemini 条目为 true 也不携带 MCP 工具', async t => {
  // 故意让模块级 Config.enableMcp 为 true，验证 sendWithProvider 遵循当次 providerSource 快照
  resetGlobalConfig(t, { enableMcp: true, smartMode: true })
  mockMcpTools = [makeMockMcpTool('mcp_memory_read')]
  requests.length = 0
  respond = () => geminiTextResponse('全局关')

  const source = makeSource({ enableMcp: false, smartMode: true })
  await core.sendMessage('你好', { messages: [] }, 'gemini-on', event, { providerSource: source })

  assert.equal(requests.length, 1)
  const tools = geminiToolNames(requests[0].body)
  assert.ok(tools.includes('lookup'))
  assert.equal(tools.includes('mcp_memory_read'), false)
})

test('smartMode 关闭或单次 disableTools 为 true 时，即使全局与条目 MCP 均为 true 也不暴露任何工具', async t => {
  resetGlobalConfig(t, { enableMcp: true, smartMode: false })
  mockMcpTools = [makeMockMcpTool('mcp_memory_read')]
  requests.length = 0
  respond = () => geminiTextResponse('无工具')

  await core.sendMessage('你好', { messages: [] }, 'gemini-on', event, {
    providerSource: makeSource({ enableMcp: true, smartMode: false })
  })
  await core.sendMessage('你好', { messages: [] }, 'gemini-on', event, {
    providerSource: makeSource({ enableMcp: true, smartMode: true }),
    disableTools: true
  })

  assert.equal(requests.length, 2)
  assert.deepEqual(geminiToolNames(requests[0].body), [])
  assert.deepEqual(geminiToolNames(requests[1].body), [])
})

test('主备失败回退时：主关→备开 与 主开→备关 均各自遵循当次执行条目的 providerInputControls.enableMcp', async t => {
  resetGlobalConfig(t, { enableMcp: true, smartMode: true })
  mockMcpTools = [makeMockMcpTool('mcp_memory_read')]

  const assertFallbackMcpSequence = async (mainId, backupId, expectedFlags, expectedText) => {
    requests.length = 0
    respond = (_body, n) => (n <= 2 ? new Error('主条目临时失败') : geminiTextResponse(expectedText))
    const res = await core.sendMessage('测试回退', { messages: [] }, mainId, event, {
      allowFallback: true,
      providerSource: makeSource({ defaultProviderId: mainId, fallbackProviderId: backupId })
    })
    assert.equal(res.text, expectedText)
    assert.deepEqual(
      requests.map(req => geminiToolNames(req.body).includes('mcp_memory_read')),
      expectedFlags
    )
  }

  // 主条目最多 2 次尝试 + 备用条目第 3 次
  await assertFallbackMcpSequence('gemini-off', 'gemini-on', [false, false, true], '备开成功')
  await assertFallbackMcpSequence('gemini-on', 'gemini-off', [true, true, false], '备关成功')
})

test('全 4 种接口（api、responses、claude、gemini）按 providerInputControls 独立控制 MCP 工具挂载，未建规则默认跟随全局开关', async t => {
  resetGlobalConfig(t, { enableMcp: true, smartMode: true })
  mockMcpTools = [makeMockMcpTool('mcp_memory_read')]
  requests.length = 0

  const channelResponses = [
    { id: 'api-1', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'api ok' } }] },
    { id: 'api-2', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'api off' } }] },
    { id: 'resp-1', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'responses ok' }] }] },
    { id: 'resp-2', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'responses off' }] }] },
    { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'claude ok' }] },
    { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'claude off' }] }
  ]
  respond = (_body, n) => channelResponses[n - 1]

  const source = makeSource({ enableMcp: true, smartMode: true })
  await core.sendMessage('你好', { messages: [] }, 'api-main', event, { providerSource: source })
  await core.sendMessage('你好', { messages: [] }, 'api-off', event, { providerSource: source })
  await core.sendMessage('你好', { messages: [] }, 'responses-main', event, { providerSource: source })
  await core.sendMessage('你好', { messages: [] }, 'responses-off', event, { providerSource: source })
  await core.sendMessage('你好', { messages: [] }, 'claude-main', event, { providerSource: source })
  await core.sendMessage('你好', { messages: [] }, 'claude-off', event, { providerSource: source })

  assert.equal(requests.length, 6)
  const apiOnTools = (requests[0].body.tools || []).map(item => item.function?.name)
  const apiOffTools = (requests[1].body.tools || []).map(item => item.function?.name)
  const respOnTools = (requests[2].body.tools || []).map(item => item.name)
  const respOffTools = (requests[3].body.tools || []).map(item => item.name)
  const claudeOnTools = (requests[4].body.tools || []).map(item => item.name)
  const claudeOffTools = (requests[5].body.tools || []).map(item => item.name)

  assert.ok(apiOnTools.includes('mcp_memory_read'), 'Chat API 未建规则默认跟随全局开启 MCP')
  assert.equal(apiOffTools.includes('mcp_memory_read'), false, 'Chat API 条目关 MCP 时不应携带 MCP 工具')
  assert.ok(apiOffTools.includes('lookup'), 'Chat API 条目关 MCP 时仍保留内置工具')

  assert.ok(respOnTools.includes('mcp_memory_read'), 'Responses API 未建规则默认跟随全局开启 MCP')
  assert.equal(respOffTools.includes('mcp_memory_read'), false, 'Responses API 条目关 MCP 时不应携带 MCP 工具')
  assert.ok(respOffTools.includes('lookup'), 'Responses API 条目关 MCP 时仍保留内置工具')

  assert.ok(claudeOnTools.includes('mcp_memory_read'), 'Claude 未建规则默认跟随全局开启 MCP')
  assert.equal(claudeOffTools.includes('mcp_memory_read'), false, 'Claude 条目关 MCP 时不应携带 MCP 工具')
  assert.ok(claudeOffTools.includes('lookup'), 'Claude 条目关 MCP 时仍保留内置工具')
})
