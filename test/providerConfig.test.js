import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { connectionVersion, PROVIDER_FIELDS } from '../utils/providerProfiles.js'

const url = new URL('../utils/config.js', import.meta.url).href

function createConfigSandbox(t, input, prefix = 'provider-config-') {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const dir = path.join(cwd, 'plugins/chatgpt-plugin/config')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'config.json')
  fs.writeFileSync(file, JSON.stringify(input))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  return { cwd, dir, file }
}

function fixture(t, input) {
  const { cwd, dir, file } = createConfigSandbox(t, input, 'provider-config-')
  return { file, dir, run: (action = '') => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    globalThis.logger = { info() {}, error() {}, warn() {} }
    globalThis.redis = { get: async () => 'gemini' }
    const { Config, providerDefaults } = await import(${JSON.stringify(url)})
    ${action}
    process.stdout.write(JSON.stringify(Config.getConfig()))
  `], { cwd, encoding: 'utf8', timeout: 10000 })) }
}

test('旧配置备份落盘、专用模型拆分、重启稳定；旧失败回退只留备份', t => {
  const old = { geminiKey: 'fixture-key', geminiModel: 'main', gemini_vqa_model: 'small', geminiSearchModel: 'small', gemini_fallbackModel: 'old-backup', translateSource: 'gemini', groupReply: { provider: 'current', model: 'old-judge' }, responsesStore: false }
  const f = fixture(t, old)
  const first = f.run()
  const second = f.run()
  assert.deepEqual(first, second)
  assert.equal(first.modelProviders.gemini.length, 2)
  assert.equal(first.modelProviders.gemini[0].name, '默认')
  assert.equal(first.modelProviders.gemini[1].name, '默认-内容识别与搜索')
  assert.equal(first.defaultProviderId, first.modelProviders.gemini[0].id)
  assert.equal(first.imageProviderId, first.translateSource)
  assert.equal(first.imageProviderId, first.videoProviderId)
  assert.equal(first.imageProviderId, first.geminiSearchProviderId)
  assert.equal(first.fallbackProviderId, '')
  assert.equal(first.groupReply.provider, 'current')
  assert.equal(first.groupReply.model, undefined)
  assert.equal(first.avatarReply.provider, 'current')
  assert.equal(first.geminiKey, undefined)
  const backups = fs.readdirSync(f.dir).filter(name => name.includes('providers-backup'))
  assert.equal(backups.length, 1)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir, backups[0]), 'utf8')), old)
  assert.equal(first.modelProviders.responses[0].responsesStore, false)
})

test('固定判断模型迁移；改名保留引用，同类重名与跨协议备用拒绝且不部分保存', t => {
  const f = fixture(t, { groupReply: { provider: 'responses', model: 'judge' } })
  const state = f.run(`
    const saved = structuredClone(Config.getConfig())
    const invalid = structuredClone(saved)
    invalid.defaultProviderId = invalid.modelProviders.api[0].id
    invalid.fallbackProviderId = invalid.modelProviders.gemini[0].id
    assert.throws(() => Config.commit(invalid), /同一协议/)
    assert.deepEqual(Config.getConfig(), saved)
    const candidate = structuredClone(saved)
    candidate.modelProviders.gemini[0].name = '我的账号'
    Config.commit(candidate)
    const duplicate = structuredClone(candidate)
    duplicate.modelProviders.gemini.push({ ...duplicate.modelProviders.gemini[0], id: 'another-id' })
    assert.throws(() => Config.commit(duplicate), /重复/)
    const removed = structuredClone(candidate)
    removed.modelProviders.responses = []
    assert.throws(() => Config.commit(removed), /先改选/)
  `)
  assert.equal(state.modelProviders.responses.find(row => row.id === state.groupReply.provider).responsesModel, 'judge')
  assert.equal(f.run().modelProviders.gemini[0].name, '我的账号')
})

test('记忆召回判断已引用的模型不能删除，解除引用才可删', t => {
  const f = fixture(t, {})
  const result = f.run(`
    const candidate = structuredClone(Config.getConfig())
    candidate.memoryRecallProvider = candidate.modelProviders.claude[0].id
    Config.commit(candidate)
    const invalid = structuredClone(candidate)
    invalid.modelProviders.claude = []
    assert.throws(() => Config.commit(invalid), /记忆召回判断引用的模型提供商不存在/)
    assert.equal(Config.getConfig().memoryRecallProvider, candidate.memoryRecallProvider)
    invalid.memoryRecallProvider = ''
    Config.commit(invalid)
  `)
  assert.equal(result.memoryRecallProvider, '')
  assert.equal(result.modelProviders.claude.length, 0)
})

test('解除引用后可清空，保存失败不改变内存或磁盘', t => {
  const f = fixture(t, {})
  f.run(`
    const candidate = structuredClone(Config.getConfig())
    candidate.defaultProviderId = candidate.imageProviderId = candidate.videoProviderId = candidate.geminiSearchProviderId = candidate.translateSource = ''
    candidate.modelProviders = { api: [], responses: [], claude: [], gemini: [] }
    Config.commit(candidate)
    const before = fs.readFileSync('plugins/chatgpt-plugin/config/config.json', 'utf8')
    const rename = fs.renameSync
    fs.renameSync = () => { throw new Error('模拟磁盘故障') }
    assert.throws(() => Config.commit({ ...candidate, debug: !candidate.debug }), /保存失败/)
    fs.renameSync = rename
    assert.equal(Config.debug, candidate.debug)
    assert.equal(fs.readFileSync('plugins/chatgpt-plugin/config/config.json', 'utf8'), before)
  `)
  assert.deepEqual(f.run().modelProviders, { api: [], responses: [], claude: [], gemini: [] })
})

test('迁移备份失败时不覆盖原配置', t => {
  const f = fixture(t, { geminiKey: 'fixture-secret' })
  const before = fs.readFileSync(f.file, 'utf8')
  // 同名备份文件无法预知时间，使用只读配置路径上的 copyFile 边界故障。
  const code = `import fs from 'node:fs'; globalThis.logger={error(){},warn(){},info(){}}; globalThis.redis={get:async()=> 'gemini'}; fs.copyFileSync=()=>{throw new Error('backup-failed')}; await import(${JSON.stringify(url)})`
  assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: path.resolve(f.dir, '../../..'), stdio: 'pipe' }), /backup-failed/)
  assert.equal(fs.readFileSync(f.file, 'utf8'), before)
})

test('已有表单但缺少版本时不补回旧来源或默认条目，显式开启官网续聊保留', t => {
  const modelProviders = { api: [], responses: [{ id: 'my-responses', name: '我的账号', responsesStore: true }], claude: [], gemini: [] }
  const f = fixture(t, { modelProviders, defaultProviderId: 'my-responses' })
  const first = f.run()
  assert.equal(first.providerConfigVersion, 1)
  assert.equal(first.defaultProviderId, 'my-responses')
  assert.equal(first.translateSource, '')
  assert.deepEqual(first.modelProviders.gemini, [])
  assert.equal(first.modelProviders.responses[0].responsesStore, true)
  assert.deepEqual(f.run(), first)
})

test('角色动图引用的提供商未解除前不能删除', t => {
  const f = fixture(t, {})
  const state = f.run(`
    const candidate = structuredClone(Config.getConfig())
    candidate.avatarReply = { ...candidate.avatarReply, provider: candidate.modelProviders.claude[0].id }
    Config.commit(candidate)
    const removed = structuredClone(candidate)
    removed.modelProviders.claude = []
    assert.throws(() => Config.commit(removed), /角色动图引用的模型提供商不存在/)
  `)
  assert.equal(state.avatarReply.provider, state.modelProviders.claude[0].id)
})

test('Gemini 提供商默认补齐回复通道三态字段，旧双键丢弃后回落 off，非法值不打开协议且不改写 thinkingLevel', t => {
  const modelProviders = {
    api: [],
    responses: [],
    claude: [],
    gemini: [
      { id: 'gemini-legacy', name: '旧条目', geminiKey: 'k1', geminiModel: 'gemini-2.5-pro', geminiThinkingLevel: 'high' },
      // 合并前的双键形态：不做等价映射，两个旧键都不许漏进重建后的行
      { id: 'gemini-old-keys', name: '旧双键', geminiKey: 'k2', geminiModel: 'gemini-2.5-flash', geminiReplyChannel: true, geminiReplyChannelStyle: 'neutral', geminiThinkingLevel: 'medium' },
      { id: 'gemini-bad-mode', name: '非法三态', geminiKey: 'k3', geminiModel: 'gemini-2.5-flash', geminiReplyChannelMode: 'invalid-mode' },
      { id: 'gemini-bool-mode', name: '布尔三态', geminiKey: 'k4', geminiModel: 'gemini-2.5-flash', geminiReplyChannelMode: true }
    ]
  }
  const f = fixture(t, { providerConfigVersion: 1, modelProviders, defaultProviderId: 'gemini-legacy' })
  const loaded = f.run()
  const legacy = loaded.modelProviders.gemini.find(row => row.id === 'gemini-legacy')
  const oldKeys = loaded.modelProviders.gemini.find(row => row.id === 'gemini-old-keys')
  const badMode = loaded.modelProviders.gemini.find(row => row.id === 'gemini-bad-mode')
  const boolMode = loaded.modelProviders.gemini.find(row => row.id === 'gemini-bool-mode')

  assert.equal(legacy.geminiReplyChannelMode, 'off')
  assert.equal(legacy.geminiThinkingLevel, 'high')

  assert.equal(oldKeys.geminiReplyChannelMode, 'off')
  assert.equal(Object.hasOwn(oldKeys, 'geminiReplyChannel'), false)
  assert.equal(Object.hasOwn(oldKeys, 'geminiReplyChannelStyle'), false)
  assert.equal(oldKeys.geminiThinkingLevel, 'medium')

  assert.equal(badMode.geminiReplyChannelMode, 'off')
  // 布尔不是三态的合法值：旧开关值即使被写进新键也不能把协议打开
  assert.equal(boolMode.geminiReplyChannelMode, 'off')

  const updated = f.run(`
    const candidate = structuredClone(Config.getConfig())
    const first = candidate.modelProviders.gemini.find(row => row.id === 'gemini-legacy')
    const second = candidate.modelProviders.gemini.find(row => row.id === 'gemini-old-keys')
    first.geminiReplyChannelMode = 'neutral'
    second.geminiReplyChannelMode = 'unknown'
    Config.commit(candidate)
  `)
  const firstAfter = updated.modelProviders.gemini.find(row => row.id === 'gemini-legacy')
  const secondAfter = updated.modelProviders.gemini.find(row => row.id === 'gemini-old-keys')
  assert.equal(firstAfter.geminiReplyChannelMode, 'neutral')
  assert.equal(firstAfter.geminiThinkingLevel, 'high')
  assert.equal(secondAfter.geminiReplyChannelMode, 'off')
  assert.equal(secondAfter.geminiThinkingLevel, 'medium')
  // 重载幂等
  assert.deepEqual(f.run(), updated)

  // 旧键随整行写盘消失：只在内存里重建不算数，磁盘上的条目也不能留旧字段
  const onDisk = JSON.parse(fs.readFileSync(f.file, 'utf8'))
  const diskRow = onDisk.modelProviders.gemini.find(row => row.id === 'gemini-old-keys')
  assert.equal(Object.hasOwn(diskRow, 'geminiReplyChannel'), false)
  assert.equal(Object.hasOwn(diskRow, 'geminiReplyChannelStyle'), false)
})

const moduleUrl = relativePath => new URL(relativePath, import.meta.url).href

function runGuoba(t, input) {
  const { cwd, file } = createConfigSandbox(t, input, 'provider-guoba-')

  const run = (code = '') => {
    const script = `
      import { mock } from 'node:test'
      globalThis.logger = { info() {}, warn() {}, error() {} }
      globalThis.redis = { get: async () => null }
      mock.module(${JSON.stringify(moduleUrl('../utils/tts.js'))}, {
        namedExports: { speakers: [], vits_emotion_map: [] }
      })
      mock.module(${JSON.stringify(moduleUrl('../utils/tts/microsoft-azure.js'))}, {
        namedExports: { supportConfigurations: [] }
      })
      const { supportGuoba } = await import(${JSON.stringify(moduleUrl('../guoba.support.js'))})
      const guoba = supportGuoba().configInfo
      const Result = {
        ok: (result, message) => ({ ok: true, message }),
        error: message => ({ ok: false, message })
      }
      const returned = await (async () => {
        ${code}
      })()
      const geminiForm = guoba.schemas.find(s => s.field === 'modelProviders.gemini')
      const topFields = guoba.schemas.map(s => s.field).filter(Boolean)
      process.stdout.write(JSON.stringify({
        returned,
        topFields,
        geminiSchemas: geminiForm?.componentProps?.schemas || [],
        displayed: await guoba.getConfigData()
      }))
      process.exit(0)
    `
    return JSON.parse(execFileSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', script], {
      cwd, encoding: 'utf8', timeout: 20000
    }))
  }
  return { file, run }
}

test('锅巴 Gemini 子表单只暴露单个回复通道三态下拉，不加全局开关，保存与重载幂等', t => {
  const initial = {
    providerConfigVersion: 1,
    modelProviders: {
      api: [],
      responses: [],
      claude: [],
      gemini: [
        { id: 'g-roleplay', name: '角色对话', geminiKey: 'k1', geminiModel: 'gemini-2.5-pro', geminiThinkingLevel: 'high' },
        { id: 'g-vision', name: '普通识图', geminiKey: 'k2', geminiModel: 'gemini-2.5-flash', geminiThinkingLevel: '' }
      ]
    },
    defaultProviderId: 'g-roleplay',
    imageProviderId: 'g-vision',
    videoProviderId: 'g-vision',
    geminiSearchProviderId: 'g-vision',
    translateSource: 'g-vision'
  }
  const g = runGuoba(t, initial)
  const before = g.run()

  assert.equal(before.topFields.includes('geminiReplyChannelMode'), false)

  const modeField = before.geminiSchemas.find(s => s.field === 'geminiReplyChannelMode')
  assert.ok(modeField, 'Gemini 子表单应暴露 geminiReplyChannelMode')
  assert.equal(modeField.component, 'Select')
  assert.equal(modeField.defaultValue, 'off')
  assert.match(modeField.bottomHelpMessage || '', /思考程度.*low/)
  assert.match(modeField.bottomHelpMessage || '', /原生搜索.*代码执行.*旁路/)
  assert.match(modeField.bottomHelpMessage || '', /关闭时按普通 Gemini 请求发送/)
  assert.match(modeField.bottomHelpMessage || '', /只影响协议外壳/)
  assert.match(modeField.bottomHelpMessage || '', /敏感词检测/)
  assert.match(modeField.bottomHelpMessage || '', /SoliUmbra/)
  // 合并后不能再留「依赖另一个控件才生效」的措辞
  assert.doesNotMatch(modeField.bottomHelpMessage || '', /仅在开启回复通道协议时生效/)
  assert.deepEqual(
    (modeField.componentProps?.options || []).map(o => [o.value, o.label]),
    [['off', '关闭'], ['meow', '猫神原味（meow）'], ['neutral', '中性通道（neutral）']]
  )
  // 旧的两个控件不能再出现在子表单里，否则用户会看到两个入口写同一件事
  assert.equal(
    before.geminiSchemas.some(s => s.field === 'geminiReplyChannel' || s.field === 'geminiReplyChannelStyle'),
    false
  )

  const saved = g.run(`
    const current = await guoba.getConfigData()
    const nextGemini = structuredClone(current.modelProviders.gemini)
    nextGemini[0].geminiReplyChannelMode = 'neutral'
    nextGemini[1].geminiReplyChannelMode = 'off'
    return await guoba.setConfigData({ 'modelProviders.gemini': nextGemini }, { Result })
  `)
  assert.equal(saved.returned.ok, true)
  assert.equal(saved.displayed.modelProviders.gemini[0].geminiReplyChannelMode, 'neutral')
  assert.equal(saved.displayed.modelProviders.gemini[0].geminiThinkingLevel, 'high')
  assert.equal(saved.displayed.modelProviders.gemini[1].geminiReplyChannelMode, 'off')

  const reloaded = g.run()
  assert.deepEqual(reloaded.displayed.modelProviders.gemini, saved.displayed.modelProviders.gemini)
})

test('输入控制与 Bot 路由表：旧配置（含 v0）自动无损迁移、空白 bindBotIds 不生成规则、防复活落盘且不影响连接版本', t => {
  for (const type of Object.keys(PROVIDER_FIELDS)) {
    assert.equal(PROVIDER_FIELDS[type].includes('bindBotIds'), false, `${type} 的 PROVIDER_FIELDS 不应包含 bindBotIds`)
    assert.equal(PROVIDER_FIELDS[type].includes('enableContextInjection'), false, `${type} 的 PROVIDER_FIELDS 不应包含 enableContextInjection`)
    assert.equal(PROVIDER_FIELDS[type].includes('geminiEnableMcp'), false, `${type} 的 PROVIDER_FIELDS 不应包含 geminiEnableMcp`)
  }

  // 1) v0 -> v1 迁移：旧顶层 geminiEnableMcp: false 不应断链丢失，应迁入 providerInputControls
  const v0Off = fixture(t, { geminiKey: 'k0', geminiModel: 'main', geminiEnableMcp: false }).run()
  assert.equal(v0Off.geminiEnableMcp, undefined)
  assert.equal(Object.hasOwn(v0Off.modelProviders.gemini[0], 'geminiEnableMcp'), false)
  assert.deepEqual(v0Off.providerInputControls, [{
    providerId: v0Off.modelProviders.gemini[0].id,
    bindBotIds: [],
    enableContextInjection: true,
    enableMcp: false
  }])

  // v0 未关闭 geminiEnableMcp 时不生成多余规则
  const v0Default = fixture(t, { geminiKey: 'k0', geminiModel: 'main' }).run()
  assert.deepEqual(v0Default.providerInputControls, [])

  // 2) v1 存量旧字段自动迁移至 providerInputControls，空白 bindBotIds / 非布尔不生成无意义规则，已有新表规则不被覆盖
  const initial = {
    providerConfigVersion: 1,
    modelProviders: {
      api: [
        { id: 'a-bind', name: 'Chat绑定', apiKey: 'k1', model: 'gpt-4o', bindBotIds: [' 1001 ', 1001, '', NaN, Infinity, { bad: 1 }, 'web_a'] },
        { id: 'a-blank', name: 'Chat空白', apiKey: 'k1b', model: 'gpt-4o-mini', bindBotIds: ['  ', ''], enableContextInjection: 'false' }
      ],
      responses: [
        { id: 'r-ctx', name: 'Resp关注入', responsesApiKey: 'k2', responsesModel: 'o3', bindBotIds: '2001, 2002；2001', enableContextInjection: false }
      ],
      claude: [
        { id: 'c-clean', name: 'Claude默认', claudeApiKey: 'k3', claudeApiModel: 'claude-3-7-sonnet' }
      ],
      gemini: [
        { id: 'g-mcp-off', name: 'Gemini关MCP', geminiKey: 'k4', geminiModel: 'gemini-2.5-pro', geminiEnableMcp: false },
        { id: 'g-str-false', name: 'Gemini字符串布尔', geminiKey: 'k5', geminiModel: 'gemini-2.5-flash', geminiEnableMcp: 'false', enableContextInjection: null }
      ]
    },
    defaultProviderId: 'a-bind'
  }
  const f = fixture(t, initial)
  const loaded = f.run(`
    assert.equal(Config.bindBotIds, undefined)
    assert.equal(Config.enableContextInjection, undefined)
    assert.equal(Config.geminiEnableMcp, undefined)
  `)
  // 4 类条目彻底剥离旧三字段
  for (const type of ['api', 'responses', 'claude', 'gemini']) {
    for (const row of loaded.modelProviders[type]) {
      assert.equal(Object.hasOwn(row, 'bindBotIds'), false)
      assert.equal(Object.hasOwn(row, 'enableContextInjection'), false)
      assert.equal(Object.hasOwn(row, 'geminiEnableMcp'), false)
    }
  }
  assert.deepEqual(loaded.providerInputControls, [
    { providerId: 'a-bind', bindBotIds: ['1001', 'web_a'], enableContextInjection: true, enableMcp: true },
    { providerId: 'r-ctx', bindBotIds: ['2001', '2002'], enableContextInjection: false, enableMcp: true },
    { providerId: 'g-mcp-off', bindBotIds: [], enableContextInjection: true, enableMcp: false }
  ])
  // 重载幂等
  assert.deepEqual(f.run(), loaded)

  // 3) 防复活回归：清空 providerInputControls 并保存后，磁盘 modelProviders 已剥离旧三字段，重载不再复活
  const apiVersionBefore = connectionVersion({ ...loaded.modelProviders.api[0], type: 'api' })
  const cleared = f.run(`
    const candidate = structuredClone(Config.getConfig())
    candidate.providerInputControls = []
    Config.commit(candidate)
  `)
  assert.deepEqual(cleared.providerInputControls, [])
  assert.equal(connectionVersion({ ...cleared.modelProviders.api[0], type: 'api' }), apiVersionBefore)
  const onDisk = JSON.parse(fs.readFileSync(f.file, 'utf8'))
  for (const type of ['api', 'responses', 'claude', 'gemini']) {
    for (const row of onDisk.modelProviders[type]) {
      assert.equal(Object.hasOwn(row, 'bindBotIds'), false)
      assert.equal(Object.hasOwn(row, 'enableContextInjection'), false)
      assert.equal(Object.hasOwn(row, 'geminiEnableMcp'), false)
    }
  }
  const reloadedAfterClear = f.run()
  assert.deepEqual(reloadedAfterClear.providerInputControls, [])

  // 4) 已有新表规则时以新表为准、不被条目上残留的旧字段覆盖
  const withExistingRule = fixture(t, {
    providerConfigVersion: 1,
    modelProviders: {
      api: [{ id: 'a1', name: 'Chat默认', apiKey: 'k1', model: 'gpt-4o', bindBotIds: ['old_bot'], enableContextInjection: false }],
      responses: [],
      claude: [],
      gemini: []
    },
    providerInputControls: [
      { providerId: 'a1', bindBotIds: ['new_bot'], enableContextInjection: true, enableMcp: false }
    ],
    defaultProviderId: 'a1'
  }).run()
  assert.deepEqual(withExistingRule.providerInputControls, [
    { providerId: 'a1', bindBotIds: ['new_bot'], enableContextInjection: true, enableMcp: false }
  ])
})

test('输入控制与 Bot 路由表校验：拦截非数组、悬空/待删除 providerId、重复 providerId 与跨规则重复 bindBotIds（含数字/字符串同值）', t => {
  const initial = {
    providerConfigVersion: 1,
    modelProviders: {
      api: [{ id: 'a1', name: 'Chat主线', apiKey: 'k1', model: 'gpt-4o' }],
      responses: [{ id: 'r1', name: 'Resp专线', responsesApiKey: 'k2', responsesModel: 'o3' }],
      claude: [{ id: 'c1', name: 'Claude线', claudeApiKey: 'k3', claudeApiModel: 'claude-3-7-sonnet' }],
      gemini: [{ id: 'g1', name: 'Gemini线', geminiKey: 'k4', geminiModel: 'gemini-2.5-pro' }]
    },
    providerInputControls: [
      { providerId: 'a1', bindBotIds: ['12345'], enableContextInjection: true, enableMcp: true }
    ],
    defaultProviderId: 'a1'
  }
  const f = fixture(t, initial)
  const updated = f.run(`
    const saved = structuredClone(Config.getConfig())

    // 非数组拦截
    const nonArr = structuredClone(saved)
    nonArr.providerInputControls = 'bad'
    assert.throws(() => Config.commit(nonArr), /数组/)

    // 空 providerId 拦截
    const emptyId = structuredClone(saved)
    emptyId.providerInputControls.push({ providerId: '', bindBotIds: [] })
    assert.throws(() => Config.commit(emptyId), /模型提供商/)

    // 悬空 providerId 拦截
    const missingId = structuredClone(saved)
    missingId.providerInputControls.push({ providerId: 'not-exist', bindBotIds: [] })
    assert.throws(() => Config.commit(missingId), /不存在/)

    // 删除仍被 providerInputControls 引用的模型条目拦截，且报错指出对应条目名称
    const delReferenced = structuredClone(saved)
    delReferenced.providerInputControls = [{ providerId: 'r1', bindBotIds: ['9001'], enableContextInjection: true, enableMcp: true }]
    delReferenced.modelProviders.responses = []
    assert.throws(() => Config.commit(delReferenced), err => /Resp专线/.test(err.message) && /不存在/.test(err.message))

    // 校验顺序：即使前两条规则存在 bindBotIds 冲突，后续规则的悬空 providerId 仍须优先拦截
    const orderCheck = structuredClone(saved)
    orderCheck.providerInputControls = [
      { providerId: 'a1', bindBotIds: ['12345'] },
      { providerId: 'c1', bindBotIds: ['12345'] },
      { providerId: 'missing-later', bindBotIds: [] }
    ]
    assert.throws(() => Config.commit(orderCheck), /不存在/)

    // 同一模型条目重复建规则拦截
    const dupProvider = structuredClone(saved)
    dupProvider.providerInputControls.push({ providerId: 'a1', bindBotIds: ['9999'], enableContextInjection: false, enableMcp: true })
    assert.throws(() => Config.commit(dupProvider), /Chat主线/)

    // 跨规则重复 bindBotIds（含数字 12345 与字符串 '12345' 同值）拦截，报错包含冲突账号与两个提供商标签
    const dupBot = structuredClone(saved)
    dupBot.providerInputControls.push({ providerId: 'c1', bindBotIds: [12345], enableContextInjection: true, enableMcp: true })
    assert.throws(
      () => Config.commit(dupBot),
      err => /12345/.test(err.message) && /Chat主线/.test(err.message) && /Claude线/.test(err.message)
    )
    assert.deepEqual(Config.getConfig(), saved)

    // 合法更新：转移账号并给 Claude 关 MCP
    const valid = structuredClone(saved)
    valid.providerInputControls = [
      { providerId: 'a1', bindBotIds: ['web_a'], enableContextInjection: true, enableMcp: true },
      { providerId: 'c1', bindBotIds: [12345], enableContextInjection: false, enableMcp: false }
    ]
    Config.commit(valid)
  `)
  assert.deepEqual(updated.providerInputControls, [
    { providerId: 'a1', bindBotIds: ['web_a'], enableContextInjection: true, enableMcp: true },
    { providerId: 'c1', bindBotIds: ['12345'], enableContextInjection: false, enableMcp: false }
  ])
  assert.deepEqual(f.run(), updated)
})

test('锅巴面板布局：对话通用设置暴露 providerInputControls，4 类提供商子表单移除旧三字段，保存清空防复活', t => {
  const initial = {
    providerConfigVersion: 1,
    modelProviders: {
      api: [{ id: 'a1', name: 'Chat默认', apiKey: 'k1', model: 'gpt-4o', bindBotIds: ['1001'] }],
      responses: [{ id: 'r1', name: 'Resp默认', responsesApiKey: 'k2', responsesModel: 'o3' }],
      claude: [{ id: 'c1', name: 'Claude默认', claudeApiKey: 'k3', claudeApiModel: 'claude-3-7-sonnet', enableContextInjection: false }],
      gemini: [{ id: 'g1', name: 'Gemini默认', geminiKey: 'k4', geminiModel: 'gemini-2.5-pro', geminiEnableMcp: false }]
    },
    defaultProviderId: 'a1'
  }
  const g = runGuoba(t, initial)
  const before = g.run(`
    const controlForm = guoba.schemas.find(s => s.field === 'providerInputControls')
    const subForms = Object.fromEntries(['api', 'responses', 'claude', 'gemini'].map(type => {
      const form = guoba.schemas.find(s => s.field === 'modelProviders.' + type)
      return [type, (form?.componentProps?.schemas || []).map(s => s.field)]
    }))
    return { controlForm, subForms }
  `)

  assert.equal(before.topFields.includes('geminiEnableMcp'), false)
  assert.equal(before.topFields.includes('enableContextInjection'), false)
  assert.equal(
    before.topFields.indexOf('providerInputControls'),
    before.topFields.indexOf('fallbackProviderId') + 1,
    'providerInputControls 应紧跟 fallbackProviderId 之后'
  )

  const controlForm = before.returned.controlForm
  assert.ok(controlForm)
  assert.equal(controlForm.label, '输入控制与 Bot 路由')
  assert.equal(controlForm.component, 'GSubForm')
  assert.equal(controlForm.componentProps?.multiple, true)
  assert.match(controlForm.bottomHelpMessage || '', /保存并刷新/)

  const controlFields = controlForm.componentProps?.schemas || []
  const providerIdField = controlFields.find(s => s.field === 'providerId')
  const bindBotIdsField = controlFields.find(s => s.field === 'bindBotIds')
  const ctxField = controlFields.find(s => s.field === 'enableContextInjection')
  const mcpField = controlFields.find(s => s.field === 'enableMcp')
  assert.equal(providerIdField?.component, 'Select')
  assert.equal(providerIdField?.required, true)
  assert.equal(providerIdField?.componentProps?.options?.length, 4)
  assert.deepEqual(providerIdField?.componentProps?.options?.[0], { label: 'Chat API - Chat默认', value: 'Chat API - Chat默认' })
  assert.deepEqual(before.displayed.providerInputControls.map(r => r.providerId), [
    'Chat API - Chat默认',
    'Claude - Claude默认',
    'Gemini - Gemini默认'
  ])
  assert.equal(bindBotIdsField?.component, 'Select')
  assert.equal(bindBotIdsField?.componentProps?.mode, 'tags')
  assert.equal(ctxField?.component, 'Switch')
  assert.equal(ctxField?.defaultValue, true)
  assert.equal(mcpField?.component, 'Switch')
  assert.equal(mcpField?.defaultValue, true)

  for (const type of ['api', 'responses', 'claude', 'gemini']) {
    const fields = before.returned.subForms[type]
    assert.equal(fields.includes('bindBotIds'), false, `modelProviders.${type} 不应再包含 bindBotIds`)
    assert.equal(fields.includes('enableContextInjection'), false, `modelProviders.${type} 不应再包含 enableContextInjection`)
    assert.equal(fields.includes('geminiEnableMcp'), false, `modelProviders.${type} 不应再包含 geminiEnableMcp`)
  }

  // 通过可读名称提交（且同次保存改名提供商），落盘仍保存稳定 UUID，重读展示新名称
  const renamedSave = g.run(`
    const current = await guoba.getConfigData()
    const nextGemini = structuredClone(current.modelProviders.gemini)
    nextGemini[0].name = 'Gemini新名'
    return await guoba.setConfigData({
      'modelProviders.gemini': nextGemini,
      providerInputControls: structuredClone(current.providerInputControls)
    }, { Result })
  `)
  assert.equal(renamedSave.returned.ok, true)
  assert.equal(renamedSave.displayed.providerInputControls[2].providerId, 'Gemini - Gemini新名')
  assert.equal(JSON.parse(fs.readFileSync(g.file, 'utf8')).providerInputControls[2].providerId, 'g1')

  // 通过锅巴保存清空规则并重载，确认旧字段不会复活
  const saved = g.run(`
    return await guoba.setConfigData({ providerInputControls: [] }, { Result })
  `)
  assert.equal(saved.returned.ok, true)
  assert.deepEqual(saved.displayed.providerInputControls, [])
  assert.deepEqual(g.run().displayed.providerInputControls, [])
})

test('Claude 与 Gemini 总上下文 Token 数默认 128000、非法值回落且不影响连接版本；锅巴移除 enableHistoryBudgetTrim 且旧配置残留不报错', t => {
  assert.equal(PROVIDER_FIELDS.claude.includes('claudeMaxModelTokens'), true)
  assert.equal(PROVIDER_FIELDS.gemini.includes('geminiMaxModelTokens'), true)

  const initial = {
    providerConfigVersion: 1,
    enableHistoryBudgetTrim: false,
    modelProviders: {
      api: [],
      responses: [],
      claude: [
        { id: 'c-default', name: 'Claude缺省', claudeApiKey: 'k1', claudeApiModel: 'claude-3-7-sonnet' },
        { id: 'c-bad-low', name: 'Claude过小', claudeApiKey: 'k2', claudeApiModel: 'claude-3-7-sonnet', claudeMaxModelTokens: 512 },
        { id: 'c-bad-str', name: 'Claude空串', claudeApiKey: 'k3', claudeApiModel: 'claude-3-7-sonnet', claudeMaxModelTokens: '' },
        { id: 'c-ok', name: 'Claude自定义', claudeApiKey: 'k4', claudeApiModel: 'claude-3-7-sonnet', claudeMaxModelTokens: 200000 }
      ],
      gemini: [
        { id: 'g-default', name: 'Gemini缺省', geminiKey: 'k1', geminiModel: 'gemini-2.5-pro' },
        { id: 'g-bad-zero', name: 'Gemini零值', geminiKey: 'k2', geminiModel: 'gemini-2.5-pro', geminiMaxModelTokens: 0 },
        { id: 'g-bad-null', name: 'Gemini空值', geminiKey: 'k3', geminiModel: 'gemini-2.5-pro', geminiMaxModelTokens: null },
        { id: 'g-1m', name: 'Gemini百万', geminiKey: 'k4', geminiModel: 'gemini-2.5-pro', geminiMaxModelTokens: 1000000 }
      ]
    },
    defaultProviderId: 'g-default'
  }

  const f = fixture(t, initial)
  const loaded = f.run()
  assert.equal(loaded.enableHistoryBudgetTrim, undefined)
  assert.equal(loaded.modelProviders.claude.find(r => r.id === 'c-default').claudeMaxModelTokens, 128000)
  assert.equal(loaded.modelProviders.claude.find(r => r.id === 'c-bad-low').claudeMaxModelTokens, 128000)
  assert.equal(loaded.modelProviders.claude.find(r => r.id === 'c-bad-str').claudeMaxModelTokens, 128000)
  assert.equal(loaded.modelProviders.claude.find(r => r.id === 'c-ok').claudeMaxModelTokens, 200000)

  assert.equal(loaded.modelProviders.gemini.find(r => r.id === 'g-default').geminiMaxModelTokens, 128000)
  assert.equal(loaded.modelProviders.gemini.find(r => r.id === 'g-bad-zero').geminiMaxModelTokens, 128000)
  assert.equal(loaded.modelProviders.gemini.find(r => r.id === 'g-bad-null').geminiMaxModelTokens, 128000)
  assert.equal(loaded.modelProviders.gemini.find(r => r.id === 'g-1m').geminiMaxModelTokens, 1000000)

  const gemVersionBefore = connectionVersion({ ...loaded.modelProviders.gemini[0], type: 'gemini' })
  const claudeVersionBefore = connectionVersion({ ...loaded.modelProviders.claude[0], type: 'claude' })

  const g = runGuoba(t, initial)
  const before = g.run(`
    const claudeForm = guoba.schemas.find(s => s.field === 'modelProviders.claude')
    return {
      claudeSchemas: claudeForm?.componentProps?.schemas || []
    }
  `)
  assert.equal(before.topFields.includes('enableHistoryBudgetTrim'), false, '全局页不应再暴露 enableHistoryBudgetTrim')
  assert.equal(before.displayed.enableHistoryBudgetTrim, undefined)

  const claudeFields = before.returned.claudeSchemas.map(s => s.field)
  const claudeMaxField = before.returned.claudeSchemas.find(s => s.field === 'claudeMaxModelTokens')
  assert.ok(claudeMaxField, 'Claude 子表单应暴露 claudeMaxModelTokens')
  assert.equal(claudeMaxField.component, 'InputNumber')
  assert.equal(claudeMaxField.defaultValue, 128000)
  assert.equal(claudeMaxField.componentProps?.min, 1024)
  assert.equal(claudeFields.indexOf('claudeMaxModelTokens'), claudeFields.indexOf('claudeApiMaxToken') + 1)

  const geminiFields = before.geminiSchemas.map(s => s.field)
  const geminiMaxField = before.geminiSchemas.find(s => s.field === 'geminiMaxModelTokens')
  assert.ok(geminiMaxField, 'Gemini 子表单应暴露 geminiMaxModelTokens')
  assert.equal(geminiMaxField.component, 'InputNumber')
  assert.equal(geminiMaxField.defaultValue, 128000)
  assert.equal(geminiMaxField.componentProps?.min, 1024)
  assert.equal(geminiFields.indexOf('geminiMaxModelTokens'), geminiFields.indexOf('geminiMaxOutputTokens') + 1)

  const saved = g.run(`
    const current = await guoba.getConfigData()
    const nextClaude = structuredClone(current.modelProviders.claude)
    const nextGemini = structuredClone(current.modelProviders.gemini)
    nextClaude[0].claudeMaxModelTokens = 256000
    nextGemini[0].geminiMaxModelTokens = 1000000
    return await guoba.setConfigData({
      'modelProviders.claude': nextClaude,
      'modelProviders.gemini': nextGemini
    }, { Result })
  `)
  assert.equal(saved.returned.ok, true)
  assert.equal(saved.displayed.modelProviders.claude[0].claudeMaxModelTokens, 256000)
  assert.equal(saved.displayed.modelProviders.gemini[0].geminiMaxModelTokens, 1000000)
  assert.equal(connectionVersion({ ...saved.displayed.modelProviders.claude[0], type: 'claude' }), claudeVersionBefore)
  assert.equal(connectionVersion({ ...saved.displayed.modelProviders.gemini[0], type: 'gemini' }), gemVersionBefore)
  const reloaded = g.run()
  assert.deepEqual(reloaded.displayed.modelProviders.claude, saved.displayed.modelProviders.claude)
  assert.deepEqual(reloaded.displayed.modelProviders.gemini, saved.displayed.modelProviders.gemini)
})

test('resolveProviderForEvent 按 modelProviderId > providerInputControls 账号绑定 > 全局默认 解析，失效 ID 安全降级', t => {
  const initial = {
    providerConfigVersion: 1,
    modelProviders: {
      api: [{ id: 'a-default', name: '全局默认', apiKey: 'k1', model: 'gpt-4o' }],
      responses: [{ id: 'r-web', name: 'Web专用', responsesApiKey: 'k2', responsesModel: 'o3' }],
      claude: [],
      gemini: [{ id: 'g-qq', name: 'QQ专用', geminiKey: 'k3', geminiModel: 'gemini-2.5-pro' }]
    },
    providerInputControls: [
      { providerId: 'r-web', bindBotIds: ['web_adapter'], enableContextInjection: true, enableMcp: true },
      { providerId: 'g-qq', bindBotIds: ['10001'], enableContextInjection: true, enableMcp: true }
    ],
    defaultProviderId: 'a-default'
  }
  const f = fixture(t, initial)
  const providersUrl = JSON.stringify(moduleUrl('../utils/providers.js'))
  f.run(`
    const { resolveProviderForEvent } = await import(${providersUrl})
    const source = Config.getConfig()

    // 1. 有效的 e.modelProviderId 优先于 self_id 绑定
    const byExplicit = resolveProviderForEvent({ self_id: 10001, modelProviderId: 'r-web' }, source)
    assert.equal(byExplicit.id, 'r-web')

    // 2. 失效/已删除的 e.modelProviderId 降级到账号绑定
    const byDegradedBind = resolveProviderForEvent({ self_id: 10001, modelProviderId: 'deleted-id' }, source)
    assert.equal(byDegradedBind.id, 'g-qq')

    // 3. 失效 ID 且无绑定时降级到全局默认
    const byDegradedDefault = resolveProviderForEvent({ self_id: 99999, modelProviderId: 'deleted-id' }, source)
    assert.equal(byDegradedDefault.id, 'a-default')

    // 4. 命中 self_id 或 bot.uin 绑定
    assert.equal(resolveProviderForEvent({ self_id: 'web_adapter' }, source).id, 'r-web')
    assert.equal(resolveProviderForEvent({ bot: { uin: 10001 } }, source).id, 'g-qq')

    // 5. 未命中绑定或缺失账号标识回落全局默认
    assert.equal(resolveProviderForEvent({ self_id: '88888' }, source).id, 'a-default')
    assert.equal(resolveProviderForEvent({}, source).id, 'a-default')
    assert.equal(resolveProviderForEvent(null, source).id, 'a-default')
  `)
})
