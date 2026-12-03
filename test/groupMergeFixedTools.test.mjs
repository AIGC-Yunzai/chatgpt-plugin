import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createToolForwardMock } from './fixtures/toolForwardMock.mjs'

// 隔离宿主与重依赖，保留三沙箱工具、HandleMessageMsgTool、KickOutTool 与 Core.collectTools 的真实实现。
const subAgentCalls = []
const forwardCalls = []

mock.module('../../../lib/common/common.js', { defaultExport: {} })
mock.module('../utils/mcp.js', { defaultExport: { getTools: () => [], isInitialized: () => false } })
mock.module('../utils/toolForward.js', { namedExports: createToolForwardMock().namedExports })
mock.module('../utils/hostedTools.js', { namedExports: { getEnabledHostedBuiltinTools: () => [] } })
mock.module('../utils/innerOs.js', { namedExports: { syncInnerOs() {} } })
mock.module('../utils/sandboxSubAgent.js', { namedExports: {
  buildSandboxSubAgentPlan: async (...args) => {
    subAgentCalls.push(args)
    throw new Error('不应进入子代理规划')
  }
} })
mock.module('../utils/common.js', { namedExports: {
  extractContentFromFile() {},
  formatDate: () => '2026-12-03 12:00:00',
  parseSourceImg() {},
  getMasterQQ: async () => [],
  getUin: e => e?.self_id ?? '999',
  getUserData: async () => ({}),
  normalizeChatMode: mode => mode,
  makeForwardMsg: async (...args) => {
    forwardCalls.push(args)
    return 'forward-msg'
  }
} })
mock.module('../utils/paimonFuction.js', { namedExports: {
  hidePrivacyInfo: s => s,
  splitString_Enter() {}
} })
mock.module('../utils/face.js', { namedExports: { convertFacesAndCQCode: text => [text] } })
mock.module('../utils/proxy.js', { namedExports: {
  getProxy() {},
  async newFetch() { return Response.json({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] }) }
} })

const REAL_TOOLS = new Set(['LocalSandboxTool', 'RemoteSandboxTool', 'VercelSandboxTool', 'HandleMessageMsgTool', 'KickOutTool'])
const coreSource = fs.readFileSync(new URL('../model/core.js', import.meta.url), 'utf8')
for (const [, name, modPath] of coreSource.matchAll(/import \{ (\w+) \} from '(\.\.\/utils\/(?:tools|anythingllm)\/[^']+)'/g)) {
  if (name === 'mergeTrustedToolArgs' || REAL_TOOLS.has(name)) continue
  mock.module(modPath, { namedExports: { [name]: class {
    name = name
    function() { return { name, description: name, parameters: { type: 'object', properties: {} } } }
    async func() { return 'ok' }
  } } })
}

let capturedTools = []
mock.module('../client/CustomGoogleGeminiClient.js', { namedExports: {
  CustomGoogleGeminiClient: class {
    constructor() { this.tools = [] }
    addTools(tools) { this.tools.push(...tools) }
    async sendMessage() {
      capturedTools = this.tools.map(t => t.name).sort()
      return { text: 'ok', id: 'id-1' }
    }
  }
} })

const Config = {
  defaultProviderId: 'gem-1',
  fallbackProviderId: '',
  modelProviders: {
    api: [],
    responses: [],
    claude: [],
    gemini: [{
      id: 'gem-1',
      name: 'Gem主',
      geminiKey: 'k-gem',
      geminiBaseUrl: 'https://gem.example.com',
      geminiModel: 'gemini-2.5-pro',
      geminiPrompt: '静态设定',
      geminiReplyChannelMode: 'off'
    }]
  },
  providerInputControls: [
    { providerId: 'gem-1', bindBotIds: [], enableContextInjection: true, enableMcp: false }
  ],
  smartMode: true,
  enableMcp: false,
  enableHooks: false,
  enableGroupContext: false,
  getCurrentTime: false,
  groupMerge: true,
  disable_sendMessage_tool: true,
  disable_SendAvatarTool: true,
  toolDefaultArr: [],
  toolGameQueryArr: [],
  serpSourceArr: [],
  toolGroupAdminArr: ['KickOut', 'HandleMsg', 'Jinyan'],
  agent_LocalSandboxSwitch: true,
  localSandboxMasterOnly: true,
  localSandboxSendCallForward: true,
  agent_RemoteSandboxSwitch: true,
  remoteSandboxMasterOnly: true,
  remoteSandboxSendCallForward: true,
  agent_VercelSandboxSwitch: true,
  vercelSandboxMasterOnly: true,
  vercelSandboxSendCallForward: true,
  debug: false
}
Config.getConfig = () => structuredClone(Object.fromEntries(Object.entries(Config).filter(([, v]) => typeof v !== 'function')))
Config.save = () => true
Config.commit = () => true
mock.module('../utils/config.js', { namedExports: { Config, providerDefaults: {} } })

globalThis.logger = { info() {}, warn() {}, error() {}, debug() {}, mark() {} }
globalThis.redis = { get: async () => null, set: async () => 'OK', del: async () => 1 }

const { default: Core } = await import('../model/core.js')
const { LocalSandboxTool } = await import('../utils/tools/LocalSandboxTool.js')
const { RemoteSandboxTool } = await import('../utils/tools/RemoteSandboxTool.js')
const { VercelSandboxTool } = await import('../utils/tools/VercelSandboxTool.js')
const { HandleMessageMsgTool } = await import('../utils/tools/HandleMessageMsgTool.js')
const { KickOutTool } = await import('../utils/tools/KickOutTool.js')

function makeEvent({ isGroup = true, isMaster = false, senderRole = 'member', botRole = 'admin' } = {}) {
  return {
    self_id: '999',
    user_id: '10001',
    group_id: isGroup ? '20001' : undefined,
    message_id: 'msg-1',
    isGroup,
    isMaster,
    sender: { user_id: '10001', role: senderRole },
    bot: {
      pickMember: async () => ({ role: botRole }),
      pickGroup: async () => ({
        recallMsg: async () => {},
        kickMember: async () => {}
      }),
      setEssenceMessage: async () => {},
      removeEssenceMessage: async () => {}
    },
    group: isGroup ? {
      group_id: '20001',
      recallMsg: async () => {},
      kickMember: async () => {}
    } : undefined,
    reply: async () => {}
  }
}

test('票02 - groupMerge=true 群聊中主人与普通群友 tools 声明列表完全一致，且 Bot 闸仍在注册层生效', async () => {
  const source = Config.getConfig()
  source.groupMerge = true

  await Core.sendMessage('hi', {}, 'gem-1', makeEvent({ isGroup: true, isMaster: true, senderRole: 'member', botRole: 'admin' }), { providerSource: source })
  const masterTools = [...capturedTools]

  await Core.sendMessage('hi', {}, 'gem-1', makeEvent({ isGroup: true, isMaster: false, senderRole: 'member', botRole: 'admin' }), { providerSource: source })
  const memberTools = [...capturedTools]

  assert.deepEqual(memberTools, masterTools, '合并群中主人与普通群友的工具声明列表必须完全一致')
  for (const expected of ['localSandbox', 'remoteSandbox', 'vercelSandbox', 'kickOut', 'handleMsg']) {
    assert.ok(memberTools.includes(expected), `合并群固定工具声明列表应包含 ${expected}`)
  }

  // Bot 闸：Bot 非群管时，即使 groupMerge=true 也不注册群管工具
  await Core.sendMessage('hi', {}, 'gem-1', makeEvent({ isGroup: true, isMaster: true, senderRole: 'owner', botRole: 'member' }), { providerSource: source })
  assert.ok(!capturedTools.includes('kickOut'), 'Bot 非群管时不得注册 kickOut')
  assert.ok(!capturedTools.includes('handleMsg'), 'Bot 非群管时不得注册 handleMsg')
})

test('票02 - groupMerge=false 群聊与私聊维持原注册层过滤，不向普通用户暴露受限工具声明', async () => {
  const nonMergeSource = Config.getConfig()
  nonMergeSource.groupMerge = false

  await Core.sendMessage('hi', {}, 'gem-1', makeEvent({ isGroup: true, isMaster: false, senderRole: 'member', botRole: 'admin' }), { providerSource: nonMergeSource })
  for (const hidden of ['localSandbox', 'remoteSandbox', 'vercelSandbox', 'kickOut', 'handleMsg']) {
    assert.ok(!capturedTools.includes(hidden), `非合并群普通群友不应看到 ${hidden}`)
  }

  const mergeSource = Config.getConfig()
  mergeSource.groupMerge = true
  await Core.sendMessage('hi', {}, 'gem-1', makeEvent({ isGroup: false, isMaster: false, senderRole: 'member', botRole: 'admin' }), { providerSource: mergeSource })
  for (const hidden of ['localSandbox', 'remoteSandbox', 'vercelSandbox', 'kickOut', 'handleMsg']) {
    assert.ok(!capturedTools.includes(hidden), `私聊普通用户不应看到 ${hidden}`)
  }
})

test('票02 - 三沙箱工具内自查在 buildSandboxSubAgentPlan 与 sendCallForward 之前直接拦截普通群友', async () => {
  subAgentCalls.length = 0
  forwardCalls.length = 0
  const memberEvent = makeEvent({ isGroup: true, isMaster: false, senderRole: 'member' })

  for (const ToolClass of [LocalSandboxTool, RemoteSandboxTool, VercelSandboxTool]) {
    const res = await new ToolClass().func({ task: 'echo hi' }, memberEvent)
    assert.match(res, /^Error: /, `${ToolClass.name} 普通群友调用必须返回 Error 拒绝文案`)
  }
  assert.equal(subAgentCalls.length, 0, '被拒绝时不得触发 buildSandboxSubAgentPlan')
  assert.equal(forwardCalls.length, 0, '被拒绝时不得触发 sendCallForward')
})

test('票02 - HandleMessageMsgTool 与 KickOutTool（含自踢与伪造参数）执行层严格拒绝普通群友且无副作用', async () => {
  const sideEffects = []
  const memberEvent = {
    isGroup: true,
    isMaster: false,
    group_id: '20001',
    message_id: 'm1',
    sender: { user_id: '10001', role: 'member' },
    group: {
      recallMsg: async () => { sideEffects.push('recall') },
      kickMember: async () => { sideEffects.push('kick') }
    },
    bot: {
      pickGroup: async () => ({ kickMember: async () => { sideEffects.push('kick') } }),
      setEssenceMessage: async () => { sideEffects.push('essence') },
      removeEssenceMessage: async () => { sideEffects.push('un-essence') }
    }
  }

  const handleRes = await new HandleMessageMsgTool().func({ type: 'recall', messageId: 'm1', isAdmin: true }, memberEvent)
  assert.match(handleRes, /^Error: /)

  // 含自踢参数（qq === e.sender.user_id）与伪造 isAdmin/sender
  const selfKickRes = await new KickOutTool().func({ qq: '10001', groupId: '20001', isPunish: 'true', isAdmin: true, sender: '10001' }, memberEvent)
  assert.match(selfKickRes, /^Error: /)

  assert.deepEqual(sideEffects, [], '普通群友被拒时不得产生任何副作用')
})
