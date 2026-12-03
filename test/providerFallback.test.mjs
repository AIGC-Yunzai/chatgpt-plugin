import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runProviderFallback, createAttemptHistory, trimConversation } from '../utils/providerFallback.js'

const main = { id: 'main' }, backup = { id: 'backup' }
test('主失败重试一次再备用，下一轮重新优先主；独立任务只调用一次', async () => {
  const calls = []
  const execute = async (row, state) => {
    calls.push(row.id)
    state.requested = true
    if (row === main) throw new Error('额度不足')
    return { text: '备用回复' }
  }
  assert.equal((await runProviderFallback(main, backup, execute)).text, '备用回复')
  assert.deepEqual(calls, ['main', 'main', 'backup'])
  calls.length = 0
  await assert.rejects(runProviderFallback(main, backup, execute, { enabled: false }), /额度不足/)
  assert.deepEqual(calls, ['main'])
})

test('工具或生成输出开始后不重试；拒绝和本地校验失败不切换', async () => {
  for (const kind of ['tool', 'output', 'local', 'refusal', 'cancel']) {
    let count = 0
    await assert.rejects(runProviderFallback(main, backup, async (row, state) => {
      count++
      state.requested = kind !== 'local'
      state.irreversible = ['tool', 'output'].includes(kind)
      throw Object.assign(new Error(kind), { noRetry: ['refusal', 'cancel'].includes(kind) })
    }))
    assert.equal(count, 1, kind)
  }
  let count = 0
  assert.equal((await runProviderFallback(main, backup, async () => { count++; return { text: '拒绝', refused: true } })).refused, true)
  assert.equal(count, 1)
})

test('空回复可回退，全失败只尝试三次；历史缓冲与输入隔离', async () => {
  let count = 0
  await assert.rejects(runProviderFallback(main, backup, async (row, state) => { count++; state.requested = true; return { text: '' } }), /有效回复/)
  assert.equal(count, 3)
  const messages = [{ role: 'user', content: '问题' }, { role: 'assistant', content: '答案' }]
  const first = createAttemptHistory('gemini', messages)
  const second = createAttemptHistory('gemini', messages)
  await first.upsertMessage({ id: first.parentMessageId, text: '失败尝试' })
  assert.deepEqual((await second.getMessageById(second.parentMessageId)).parts, [{ text: '答案' }])
  assert.equal(messages[1].content, '答案')
})

test('trimConversation：旧配置残留 enableHistoryBudgetTrim: false 不报错也不跳过预算裁剪；4 接口按 type 严格读取各自预算且防顶层字段遮蔽', () => {
  const big = '中'.repeat(50000)
  const messages = [
    { role: 'user', content: `u1:${big}` },
    { role: 'assistant', content: `a1:${big}` },
    { role: 'user', content: `u2:${big}` },
    { role: 'assistant', content: `a2:${big}` },
    { role: 'user', content: `u3:${big}` },
    { role: 'assistant', content: `a3:${big}` }
  ]

  // 1) 旧配置残留 enableHistoryBudgetTrim: false 时不报错，且仍按预算裁剪（默认 128000 - 65536 = 62464 -> 124928 字符）
  const legacyFlagIgnored = trimConversation(messages, { chatgptBlockCount: 0, enableHistoryBudgetTrim: false })
  assert.equal(legacyFlagIgnored.length, 2)
  assert.ok(legacyFlagIgnored[0].content.startsWith('u3:'))

  // 2) Gemini 调大总上下文至 1000000 时，30 万字符历史在预算内（(1000000 - 65536) * 2 = 1,868,928）不被提前截断；
  // 即使顶层残留 api 的 maxModelTokens: 2048 / apiMaxToken: 512 也不得遮蔽 Gemini 自身预算
  const gemini1M = trimConversation(messages, {
    type: 'gemini',
    chatgptBlockCount: 0,
    maxModelTokens: 2048,
    apiMaxToken: 512,
    geminiMaxModelTokens: 1000000,
    geminiMaxOutputTokens: 65536
  })
  assert.equal(gemini1M.length, 6)
  assert.ok(gemini1M[0].content.startsWith('u1:'))

  // 3) Claude 调大总上下文至 300000 且顶层残留 maxModelTokens: 2048 / apiMaxToken: 512：完整保留全部 6 条
  const claude300k = trimConversation(messages, {
    type: 'claude',
    chatgptBlockCount: 0,
    maxModelTokens: 2048,
    apiMaxToken: 512,
    claudeMaxModelTokens: 300000,
    claudeApiMaxToken: 65536
  })
  assert.equal(claude300k.length, 6)
  assert.ok(claude300k[0].content.startsWith('u1:'))

  // 4) Chat API 与 Responses API 各自严格读取对应协议预算
  const apiTight = trimConversation(messages, {
    type: 'api',
    chatgptBlockCount: 0,
    maxModelTokens: 128000,
    apiMaxToken: 65536,
    geminiMaxModelTokens: 1000000
  })
  assert.equal(apiTight.length, 2)
  assert.ok(apiTight[0].content.startsWith('u3:'))

  const responsesWide = trimConversation(messages, {
    type: 'responses',
    chatgptBlockCount: 0,
    maxModelTokens: 2048,
    apiMaxToken: 512,
    responsesMaxModelTokens: 300000,
    responsesApiMaxToken: 65536
  })
  assert.equal(responsesWide.length, 6)
  assert.ok(responsesWide[0].content.startsWith('u1:'))
})

test('票03 - trimConversation 触顶按 25% 水位线分批裁剪（条数上限与预算上限），裁后下轮不重裁，奇数上限向下取偶', () => {
  const makePairs = n => Array.from({ length: n }, (_, i) => [
    { role: 'user', content: `u${i + 1}` },
    { role: 'assistant', content: `a${i + 1}` }
  ]).flat()

  // 1) 条数上限 20（奇数 21 向下取偶同为 20）：22 条触顶一次裁掉 floor(22*0.25/2)*2 = 4 条，剩 18 条
  const afterTrim = trimConversation(makePairs(11), { chatgptBlockCount: 21 })
  assert.equal(afterTrim.length, 18)
  assert.equal(afterTrim[0].content, 'u3')

  // 裁后下一轮再增 2 条达到 20 条：不再触发裁剪，历史前缀保持稳定
  const nextTurn = trimConversation([
    ...afterTrim,
    { role: 'user', content: 'u12' },
    { role: 'assistant', content: 'a12' }
  ], { chatgptBlockCount: 21 })
  assert.equal(nextTurn.length, 20)
  assert.equal(nextTurn[0].content, 'u3')

  // 2) 字符预算上限触发 25% 批裁：20 条 × 100 字 = 2000 字 > budget*2(1800)，一次裁 4 条剩 16 条（1600 <= 1800）
  const chunkedBudgetMsgs = Array.from({ length: 10 }, (_, i) => [
    { role: 'user', content: `u${i + 1}:`.padEnd(100, 'x') },
    { role: 'assistant', content: `a${i + 1}:`.padEnd(100, 'y') }
  ]).flat()
  const budgetTrimmed = trimConversation(chunkedBudgetMsgs, {
    chatgptBlockCount: 0,
    maxModelTokens: 1000,
    apiMaxToken: 100
  })
  assert.equal(budgetTrimmed.length, 16)
  assert.ok(budgetTrimmed[0].content.startsWith('u3:'))
})

test('票03 - runProviderFallback 将尝试序号 attemptIndex 透传给 execute(row, state, i)', async () => {
  const seen = []
  const res = await runProviderFallback(main, backup, async (row, state, attemptIndex) => {
    seen.push({ id: row.id, attemptIndex })
    state.requested = true
    if (attemptIndex < 2) throw new Error('临时失败')
    return { text: 'ok' }
  })
  assert.equal(res.text, 'ok')
  assert.deepEqual(seen, [
    { id: 'main', attemptIndex: 0 },
    { id: 'main', attemptIndex: 1 },
    { id: 'backup', attemptIndex: 2 }
  ])
})

test('票03 - providerConfig.pickGeminiKey 按 sessionKey 确定性哈希选号并支持 retryOffset 偏移与无参回退', async () => {
  const { providerConfig } = await import('../utils/providers.js')
  const cfg = providerConfig(
    { id: 'gem-1', type: 'gemini', geminiKey: 'key-A, key-B; key-C' },
    { geminiKey: '' }
  )
  assert.equal(typeof cfg.pickGeminiKey, 'function')

  const first = cfg.pickGeminiKey('CHATGPT:CONVERSATIONS_V2:gem-1:v1:group-100', 0)
  const second = cfg.pickGeminiKey('CHATGPT:CONVERSATIONS_V2:gem-1:v1:group-100', 0)
  assert.deepEqual(first, second, '相同 sessionKey 多次取号必须确定性一致')
  assert.equal(first.total, 3)
  assert.ok(first.index >= 0 && first.index < 3)
  assert.equal(first.key, ['key-A', 'key-B', 'key-C'][first.index])

  const retry1 = cfg.pickGeminiKey('CHATGPT:CONVERSATIONS_V2:gem-1:v1:group-100', 1)
  const retry2 = cfg.pickGeminiKey('CHATGPT:CONVERSATIONS_V2:gem-1:v1:group-100', 2)
  assert.equal(retry1.index, (first.index + 1) % 3)
  assert.equal(retry2.index, (first.index + 2) % 3)
  assert.notEqual(retry1.key, first.key)

  // 无 sessionKey 时仍返回有效 key，且保留 getGeminiKey 随机回退
  const fallback = cfg.pickGeminiKey(undefined, 0)
  assert.equal(fallback.total, 3)
  assert.ok(['key-A', 'key-B', 'key-C'].includes(fallback.key))
  assert.ok(['key-A', 'key-B', 'key-C'].includes(cfg.getGeminiKey))
})
