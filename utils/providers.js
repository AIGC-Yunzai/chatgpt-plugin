import { createHash } from 'node:crypto'
import { Config } from './config.js'
import { eventBotId } from './botReplyWhitelist.js'
import { findProvider, MODEL_FIELDS, PROVIDER_FIELDS, connectionVersion } from './providerProfiles.js'

function findInputControl(source, providerId) {
  const targetId = String(providerId ?? '').trim()
  if (!targetId || !Array.isArray(source?.providerInputControls)) return null
  return source.providerInputControls.find(rule =>
    rule && typeof rule === 'object' && String(rule.providerId ?? '').trim() === targetId
  ) || null
}

export function resolveProvider(id = Config.defaultProviderId, source = Config.getConfig()) {
  const reference = id === 'current' ? source.defaultProviderId : id
  const row = findProvider(source, reference)
  if (!row) throw new Error('模型提供商未配置或已删除，请在锅巴重新选择')
  return structuredClone(row)
}

/**
 * 按事件来源解析命中的模型提供商：
 * 1. 已在请求链路上确定的 e.modelProviderId（若已被删除则安全降级）；
 * 2. 按 eventBotId(e) 匹配 providerInputControls 中配置的提供商账号绑定规则；
 * 3. 未命中或事件无账号标识时回落全局 defaultProviderId。
 */
export function resolveProviderForEvent(e, source = Config.getConfig()) {
  if (e?.modelProviderId) {
    const explicit = findProvider(source, e.modelProviderId)
    if (explicit) return structuredClone(explicit)
  }
  const botId = eventBotId(e)
  if (botId && Array.isArray(source?.providerInputControls)) {
    const matchedRule = source.providerInputControls.find(rule =>
      Array.isArray(rule?.bindBotIds) && rule.bindBotIds.some(id => String(id ?? '').trim() === botId)
    )
    if (matchedRule?.providerId) {
      const bound = findProvider(source, matchedRule.providerId)
      if (bound) return structuredClone(bound)
    }
  }
  return resolveProvider(source.defaultProviderId, source)
}

/** 请求独占的配置视图；不从其他条目补取连接或模型参数。 */
export function providerConfig(row, source = Config.getConfig()) {
  const config = { ...structuredClone(source), ...structuredClone(row) }
  const control = findInputControl(source, row?.id)
  // 显式投影条目级开关，严禁直接展开 rule 覆盖顶层全局 enableMcp
  config.enableContextInjection = control?.enableContextInjection !== false
  config.providerEnableMcp = control?.enableMcp !== false
  const parseGeminiKeys = () => String(config.geminiKey || '').split(/[,，;]/).map(key => key.trim()).filter(Boolean)
  Object.defineProperty(config, 'getGeminiKey', { get() {
    const keys = parseGeminiKeys()
    return keys[Math.floor(Math.random() * keys.length)] || ''
  } })
  Object.defineProperty(config, 'pickGeminiKey', {
    value(sessionKey, retryOffset = 0) {
      const keys = parseGeminiKeys()
      const total = keys.length
      if (total === 0) return { key: '', index: -1, total: 0 }
      const offset = Number.isFinite(Number(retryOffset)) ? Math.trunc(Number(retryOffset)) : 0
      const baseIndex = (typeof sessionKey === 'string' && sessionKey.trim())
        ? createHash('sha256').update(sessionKey).digest().readUInt32BE(0) % total
        : Math.floor(Math.random() * total)
      const index = ((baseIndex + offset) % total + total) % total
      return { key: keys[index], index, total }
    }
  })
  return config
}

export function currentProviderType() { return resolveProvider().type }
export function currentProviderId() { return Config.defaultProviderId }
export function currentProviderConfig() { return providerConfig(resolveProvider()) }
export function providerModel(row) { return row[MODEL_FIELDS[row.type]] || '' }
export function providerConversationKey(row, scope) {
  return `CHATGPT:CONVERSATIONS_V2:${row.id}:${connectionVersion(row)}:${scope}`
}

export function updateProvider(id, changes) {
  const candidate = structuredClone(Config.getConfig())
  const found = resolveProvider(id, candidate)
  const row = candidate.modelProviders[found.type].find(row => row.id === id)
  for (const [field, value] of Object.entries(changes)) {
    if (!PROVIDER_FIELDS[found.type].includes(field)) throw new Error('该设置不属于当前模型提供商')
    row[field] = value
  }
  Config.commit(candidate)
}
