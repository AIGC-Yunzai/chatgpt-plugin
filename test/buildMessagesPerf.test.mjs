import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ChatGPTAPI } from '../utils/openai/chatgpt-api.js'

/**
 * `_buildMessages` 的 token 估算必须随消息条数线性增长。
 *
 * 旧实现每加一条历史就把整个 nextMessages 重扫一遍（O(n²)）：1000 条约 570ms，
 * 而且这是同步阻塞，会卡住同进程的其它会话；工具轮每轮还要再跑一次。
 * 这里用时间上界兜底——不是精确基准，只拦住退回平方复杂度。
 */
test('1000 条历史时 _buildMessages 保持线性，不退回 O(n²)', async () => {
  const store = new Map()
  let parentMessageId
  for (let i = 0; i < 1000; i += 1) {
    const id = `bench-${i}`
    store.set(id, {
      id, parentMessageId,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `第 ${i} 条`.repeat(20),
      content: `第 ${i} 条`.repeat(20)
    })
    parentMessageId = id
  }
  const api = new ChatGPTAPI({
    apiKey: 'bench',
    getMessageById: async id => store.get(id),
    upsertMessage: async () => {},
    maxModelTokens: 2000000,
    maxResponseTokens: 8192,
    chatgptBlockCount: 0
  })
  const opts = { systemMessage: '人设与规则'.repeat(200), turnContext: '本轮环境'.repeat(50) }
  const currentMessages = [{ role: 'user', content: '现在这个问题', parentMessageId }]

  const start = performance.now()
  const built = await api._buildMessages(currentMessages, opts, {})
  const elapsed = performance.now() - start

  // system 1 条 + 历史 1000 条 + 本轮 1 条
  assert.equal(built.messages.length, 1002)
  // 实测增量累加约 7ms，旧实现约 570ms；阈值取 250ms，慢机器也不误报
  assert.ok(elapsed < 250, `1000 条历史组装耗时 ${elapsed.toFixed(1)}ms，疑似退回 O(n²)`)
})
