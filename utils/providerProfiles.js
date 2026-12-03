import { randomUUID, createHash } from 'node:crypto'
import { RECALL_MODE_ALL } from './memory/recallMode.js'

export const PROVIDER_LABELS = { api: 'Chat API', responses: 'Responses API', claude: 'Claude', gemini: 'Gemini' }
export const PROVIDER_FIELDS = {
  api: ['apiKey', 'openAiBaseUrl', 'model', 'promptPrefixOverride', 'temperature', 'reasoningEffort', 'apiMaxToken', 'maxModelTokens', 'apiStream'],
  responses: ['responsesApiKey', 'responsesApiBaseUrl', 'responsesModel', 'responsesSystemPrompt', 'responsesTemperature', 'responsesReasoningEffort', 'responsesApiMaxToken', 'responsesMaxModelTokens', 'responsesStore', 'responsesFileSearchVectorStoreIds', 'responsesFileSearchMaxNumResults'],
  claude: ['claudeApiKey', 'claudeApiBaseUrl', 'claudeApiModel', 'claudeSystemPrompt', 'claudeApiTemperature', 'claudeApiMaxToken', 'claudeMaxModelTokens'],
  gemini: ['geminiKey', 'geminiBaseUrl', 'geminiModel', 'geminiPrompt', 'gemini_temperature', 'geminiThinkingLevel', 'geminiMaxOutputTokens', 'geminiMaxModelTokens', 'geminiEnableGoogleSearch', 'geminiEnableCodeExecution', 'geminiReplyChannelMode']
}
const DEFAULT_MAX_MODEL_TOKENS = 128000
const MIN_MAX_MODEL_TOKENS = 1024
function normalizeMaxModelTokens(value) {
  if (value === null || value === '' || typeof value === 'boolean' || typeof value === 'object') return DEFAULT_MAX_MODEL_TOKENS
  const n = Number(value)
  return Number.isFinite(n) && n >= MIN_MAX_MODEL_TOKENS ? n : DEFAULT_MAX_MODEL_TOKENS
}
const GEMINI_REPLY_CHANNEL_MODES = new Set(['off', 'meow', 'neutral'])
const GEMINI_REPLY_CHANNEL_STYLES = new Set(['meow', 'neutral'])
/**
 * 三态非法值一律归 off：这条协议会完整破限并改写请求结构，坏配置必须失败到关闭一侧，
 * 不能像风格那样回退到某个「看起来能用」的默认值把协议打开。
 */
export function normalizeGeminiReplyChannelMode(value) {
  return GEMINI_REPLY_CHANNEL_MODES.has(value) ? value : 'off'
}
export function normalizeGeminiReplyChannelStyle(value) {
  return GEMINI_REPLY_CHANNEL_STYLES.has(value) ? value : 'meow'
}
export const MODEL_FIELDS = { api: 'model', responses: 'responsesModel', claude: 'claudeApiModel', gemini: 'geminiModel' }
export const KEY_FIELDS = { api: 'apiKey', responses: 'responsesApiKey', claude: 'claudeApiKey', gemini: 'geminiKey' }
export const URL_FIELDS = { api: 'openAiBaseUrl', responses: 'responsesApiBaseUrl', claude: 'claudeApiBaseUrl', gemini: 'geminiBaseUrl' }
export const PROMPT_FIELDS = { api: 'promptPrefixOverride', responses: 'responsesSystemPrompt', claude: 'claudeSystemPrompt', gemini: 'geminiPrompt' }
export const emptyProviders = () => ({ api: [], responses: [], claude: [], gemini: [] })
/**
 * 锅巴专属的纯展示字段：**不能**放进 PROVIDER_FIELDS。
 * 那张表里的键会被 config.js 的 Proxy 当成裸属性名按首匹配解析（`Config.note` 会变成"默认提供商的备注"，
 * 且默认条目换协议后语义随之改变），也会被 updateProvider 当成可写字段。
 * 但 normalizeProviders 是按白名单重建整行的，白名单外的键一律丢弃，所以这些字段必须在这里单独保留，
 * 否则锅巴里填的备注在保存那一刻就没了（面板仍提示保存成功）。
 */
export const PROVIDER_NOTE_FIELDS = ['note']

/**
 * 「提供商账号绑定」字段清洗：用于 `providerInputControls` 规则清洗与存量旧字段迁移清洗，
 * 统一转字符串、trim、过滤空串并去重，不参与 connectionVersion 哈希计算。
 */
function normalizeBindBotIds(value) {
  const list = Array.isArray(value)
    ? value
    : (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)))
      ? String(value).split(/[,，;；|\s]/)
      : []
  return [...new Set(
    list
      .filter(item => typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item)))
      .map(item => String(item).trim())
      .filter(Boolean)
  )]
}

export function listProviders(config) {
  return Object.keys(PROVIDER_FIELDS).flatMap(type => (config.modelProviders?.[type] || []).map(row => ({ ...row, type })))
}

export function findProvider(config, id) {
  return listProviders(config).find(row => row.id === id)
}

export function providerLabel(row) {
  return `${PROVIDER_LABELS[row.type]} - ${row.name}`
}

export function connectionVersion(row) {
  return createHash('sha256').update(JSON.stringify([row.type, row[URL_FIELDS[row.type]], row[KEY_FIELDS[row.type]], row[MODEL_FIELDS[row.type]]])).digest('hex').slice(0, 16)
}

function normalizeProviderInputControls(config, legacyControls, previousConfig = null) {
  // 合并迁移至 providerInputControls：已有该 providerId 规则时以新表为准，不覆盖
  const existingProviderIds = new Set(
    config.providerInputControls
      .filter(rule => rule && typeof rule === 'object')
      .map(rule => String(rule.providerId ?? '').trim())
      .filter(Boolean)
  )
  const mergedControls = [...config.providerInputControls]
  for (const legacyRule of legacyControls) {
    if (!existingProviderIds.has(legacyRule.providerId)) {
      mergedControls.push(legacyRule)
      existingProviderIds.add(legacyRule.providerId)
    }
  }

  // 第 1 步：校验规则结构、providerId 非空且指向当前存在的提供商条目
  const resolved = mergedControls.map(rule => {
    if (!rule || typeof rule !== 'object') throw new Error('输入控制与 Bot 路由规则格式错误')
    const providerId = String(rule.providerId ?? '').trim()
    if (!providerId) throw new Error('输入控制与 Bot 路由规则必须选择模型提供商')
    const target = findProvider(config, providerId)
    if (!target) {
      const prev = previousConfig ? findProvider(previousConfig, providerId) : null
      const refName = prev ? providerLabel(prev) : providerId
      throw new Error(`输入控制与 Bot 路由引用的模型提供商（${refName}）不存在，请先改选再删除`)
    }
    return { rule, providerId, target, currentLabel: providerLabel(target) }
  })

  // 第 2 步：校验 providerId 在 providerInputControls 内唯一
  const seenProviders = new Set()
  for (const { providerId, currentLabel } of resolved) {
    if (seenProviders.has(providerId)) {
      throw new Error(`模型提供商 ${currentLabel} 不能重复配置多条输入控制规则`)
    }
    seenProviders.add(providerId)
  }

  // 第 3 步：清洗去重 bindBotIds 并校验同一 Bot 账号跨规则最多绑定一次
  const boundBots = new Map()
  return resolved.map(({ rule, providerId, currentLabel }) => {
    const bindBotIds = normalizeBindBotIds(rule.bindBotIds)
    for (const botId of bindBotIds) {
      const existing = boundBots.get(botId)
      if (existing) {
        throw new Error(`Bot 账号 ${botId} 不能同时绑定到多个模型提供商：${existing} 与 ${currentLabel}`)
      }
      boundBots.set(botId, currentLabel)
    }
    return {
      providerId,
      bindBotIds,
      enableContextInjection: rule.enableContextInjection !== false,
      enableMcp: rule.enableMcp !== false
    }
  })
}

export function normalizeProviders(config, defaults, previousConfig = null) {
  if (config.providerInputControls === undefined) config.providerInputControls = []
  if (!Array.isArray(config.providerInputControls)) throw new Error('输入控制与 Bot 路由配置必须是表单数组')
  const ids = new Set()
  const legacyControls = []
  for (const type of Object.keys(PROVIDER_FIELDS)) {
    const rows = config.modelProviders?.[type]
    if (!Array.isArray(rows)) throw new Error(`${PROVIDER_LABELS[type]} 配置必须是表单数组`)
    const names = new Set()
    config.modelProviders[type] = rows.map(input => {
      if (!input || typeof input !== 'object') throw new Error(`${PROVIDER_LABELS[type]} 配置格式错误`)
      const row = { ...structuredClone(defaults[type]), id: input.id || randomUUID(), name: String(input.name || '').trim() }
      if (!row.name || names.has(row.name)) throw new Error(`${PROVIDER_LABELS[type]} 名称不能为空或重复：${row.name}`)
      if (!/^[a-zA-Z0-9_-]+$/.test(row.id) || ids.has(row.id)) throw new Error('模型提供商 ID 无效或重复')
      names.add(row.name)
      ids.add(row.id)
      for (const field of PROVIDER_FIELDS[type]) {
        if (Object.hasOwn(input, field)) row[field] = structuredClone(input[field])
      }
      // 缺省写成空串而不是留着 undefined：undefined 会在 JSON.stringify 时整个键消失，
      // 同一条目于是有时带 note 有时不带，往返比较和 Object.hasOwn 判断都会不一致。
      for (const field of PROVIDER_NOTE_FIELDS) row[field] = String(input[field] ?? '').trim()
      // 存量旧字段仅在存在真实非默认控制值时收集迁移，归一化后的提供商条目彻底剥离这三项控制字段
      const legacyBindBotIds = normalizeBindBotIds(input.bindBotIds)
      const legacyContextOff = input.enableContextInjection === false
      const legacyMcpOff = type === 'gemini' && input.geminiEnableMcp === false
      if (legacyBindBotIds.length > 0 || legacyContextOff || legacyMcpOff) {
        legacyControls.push({
          providerId: row.id,
          bindBotIds: legacyBindBotIds,
          enableContextInjection: !legacyContextOff,
          enableMcp: !legacyMcpOff
        })
      }
      const model = MODEL_FIELDS[type]
      if (Array.isArray(row[model])) row[model] = row[model][0] || ''
      row[URL_FIELDS[type]] = String(row[URL_FIELDS[type]] ?? '').trim().replace(/\/+$/, '')
      if (type === 'claude') {
        row.claudeMaxModelTokens = normalizeMaxModelTokens(row.claudeMaxModelTokens)
      }
      if (type === 'gemini') {
        row.geminiMaxModelTokens = normalizeMaxModelTokens(row.geminiMaxModelTokens)
        row.geminiReplyChannelMode = normalizeGeminiReplyChannelMode(row.geminiReplyChannelMode)
      }
      return row
    })
  }
  config.providerInputControls = normalizeProviderInputControls(config, legacyControls, previousConfig)
  const requireRef = (id, label, type) => {
    if (!id) return
    const row = findProvider(config, id)
    if (!row) throw new Error(`${label}引用的模型提供商不存在，请先改选再删除`)
    if (type && row.type !== type) throw new Error(`${label}只能选择 ${PROVIDER_LABELS[type]}`)
  }
  requireRef(config.defaultProviderId, '默认模型')
  requireRef(config.fallbackProviderId, '失败回退模型')
  if (config.fallbackProviderId) {
    const main = findProvider(config, config.defaultProviderId)
    const backup = findProvider(config, config.fallbackProviderId)
    if (!main || main.type !== backup.type || main.id === backup.id) throw new Error('失败回退模型必须与主模型属于同一协议，且不能选择主模型自身')
  }
  for (const [id, label, type] of [
    [config.imageProviderId, '图片识别'], [config.videoProviderId, '视频识别', 'gemini'],
    [config.geminiSearchProviderId, 'Gemini 原生搜索', 'gemini'],
    [config.translateSource === 'baidu' ? '' : config.translateSource, '翻译'],
    [config.groupReply?.provider === 'current' ? '' : config.groupReply?.provider, '群聊判断'],
    [config.avatarReply?.provider === 'current' ? '' : config.avatarReply?.provider, '角色动图'],
    // 'current' 与 RECALL_MODE_ALL 是召回模式的哨兵值（跟随全局 / 按权重导入），不是 provider 引用
    [['current', RECALL_MODE_ALL].includes(config.memoryRecallProvider) ? '' : config.memoryRecallProvider, '记忆召回判断'],
    [config.sandboxSubAgentProvider === 'current' ? '' : config.sandboxSubAgentProvider, '子代理']
  ]) requireRef(id, label, type)
  return config
}

export function migrateProviders(config, defaults, oldUse = 'api') {
  if (config.providerConfigVersion === 1) return false
  // 新格式数组即使显式为空也不能被旧数据覆盖。
  if (config.modelProviders) {
    config.providerConfigVersion = 1
    return true
  }
  config.modelProviders = emptyProviders()
  const aliases = {}
  for (const type of Object.keys(PROVIDER_FIELDS)) {
    const row = { ...structuredClone(defaults[type]), id: randomUUID(), name: '默认' }
    for (const field of PROVIDER_FIELDS[type]) if (Object.hasOwn(config, field)) row[field] = config[field]
    config.modelProviders[type].push(row)
    aliases[type] = row.id
  }
  aliases.openai = aliases.api
  config.defaultProviderId = aliases[oldUse] || aliases.api
  config.fallbackProviderId = ''
  const cloneModel = (type, model, name) => {
    const base = config.modelProviders[type][0]
    if (!model || model === base[MODEL_FIELDS[type]]) return base.id
    const row = { ...structuredClone(base), id: randomUUID(), name, [MODEL_FIELDS[type]]: model }
    config.modelProviders[type].push(row)
    return row.id
  }
  const vqa = config.gemini_vqa_model || defaults.gemini.geminiModel
  const search = config.geminiSearchModel || defaults.gemini.geminiModel
  config.imageProviderId = cloneModel('gemini', vqa, vqa === search ? '默认-内容识别与搜索' : '默认-内容识别')
  config.videoProviderId = config.imageProviderId
  config.geminiSearchProviderId = vqa === search ? config.imageProviderId : cloneModel('gemini', search, '默认-搜索')
  config.translateSource = config.translateSource === 'baidu' ? 'baidu' : config.translateSource === 'gemini' ? config.imageProviderId : aliases[config.translateSource] || aliases.api
  const judge = config.groupReply || {}
  if (judge.provider && judge.provider !== 'current') {
    const type = judge.provider === 'openai' ? 'api' : judge.provider
    judge.provider = aliases[type] ? cloneModel(type, judge.model, '默认-群聊判断') : judge.provider
  }
  delete judge.model
  config.groupReply = judge
  if (config.sandboxSubAgentProvider && config.sandboxSubAgentProvider !== 'current') config.sandboxSubAgentProvider = aliases[config.sandboxSubAgentProvider] || config.sandboxSubAgentProvider
  if (config.geminiEnableMcp === false) {
    if (!Array.isArray(config.providerInputControls)) config.providerInputControls = []
    config.providerInputControls.push({
      providerId: aliases.gemini,
      bindBotIds: [],
      enableContextInjection: true,
      enableMcp: false
    })
  }
  config.providerConfigVersion = 1
  return true
}
