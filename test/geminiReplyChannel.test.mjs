import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createAttemptHistory } from '../utils/providerFallback.js'
import { createToolForwardMock } from './fixtures/toolForwardMock.mjs'

// 仅替换宿主、合并转发和网络边界，通过 CustomGoogleGeminiClient.sendMessage 公开缝隙验证回复通道协议。
const Config = { geminiMaxOutputTokens: 1024, gemini_temperature: 0.3, llm_maxToolRounds: 3 }
mock.module('../utils/config.js', { namedExports: { Config } })
mock.module('../utils/common.js', { namedExports: { makeForwardMsg() {} } })
mock.module('../utils/paimonFuction.js', { namedExports: { splitString_Enter() {} } })
const toolForwardMock = createToolForwardMock()
const toolCallForwardCalls = []
mock.module('../utils/toolForward.js', {
  namedExports: {
    ...toolForwardMock.namedExports,
    sendToolCallForwardMsg(e, records, title) {
      toolCallForwardCalls.push({ records, title })
    }
  }
})
mock.module('../utils/face.js', { namedExports: { convertFacesAndCQCode: text => [text] } })
mock.module('../utils/proxy.js', { namedExports: { newFetch() { throw new Error('不应请求真实网络') } } })

const warnLogs = []
globalThis.logger = {
  info() {},
  warn(...args) { warnLogs.push(args.map(String).join(' ')) },
  error() {},
  debug() {}
}

const { CustomGoogleGeminiClient } = await import('../client/CustomGoogleGeminiClient.js')

const SKIP_SIG = 'skip_thought_signature_validator'

function makeSoliumbraResponse({ thinkNya = '简短思考', gameContent = '正式回复', extraParts = [] } = {}) {
  return Response.json({
    candidates: [{
      finishReason: 'STOP',
      content: {
        role: 'model',
        parts: [
          ...extraParts,
          {
            functionCall: {
              name: 'soliumbra_reply',
              args: { think_nya: thinkNya, game_content: gameContent }
            }
          }
        ]
      }
    }]
  })
}

async function collectStoredChain(history, startId) {
  const chain = []
  let cursor = startId
  while (cursor) {
    const message = await history.getMessageById(cursor)
    if (!message) break
    chain.push(message)
    cursor = message.parentMessageId
  }
  return chain.reverse()
}

test('开启回复通道协议：发包投影静态基线、顶层 thoughtSignature、工具声明与解包落库纯对话，跨轮基线逐字节一致', async () => {
  toolForwardMock.forwardCalls.length = 0
  toolCallForwardCalls.length = 0
  const history = createAttemptHistory('gemini')
  const requests = []
  let toolStartCount = 0

  const client = new CustomGoogleGeminiClient({
    key: 'fixture-key',
    model: 'fixture-model',
    config: Config,
    ...history,
    onToolStart: () => { toolStartCount++ },
    fetch: async (url, options) => {
      requests.push(JSON.parse(options.body))
      if (requests.length === 1) {
        return makeSoliumbraResponse({
          thinkNya: '第一轮外置思考',
          gameContent: '<game>\n<think>野生思考</think>\n你好，我是角色正文。\n</game>'
        })
      }
      if (requests.length === 2) {
        return makeSoliumbraResponse({
          thinkNya: '第二轮外置思考',
          gameContent: '第二轮纯净回复。'
        })
      }
      return Response.json({
        candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: '普通模式续聊成功' }] } }]
      })
    }
  })

  // 第 1 轮：无历史，开启协议
  const first = await client.sendMessage('你好呀', {
    system: '你是测试角色小派，请保持温柔语气。',
    geminiReplyChannel: true,
    geminiReplyChannelStyle: 'meow'
  })

  assert.equal(toolStartCount, 0, '仅调用 soliumbra_reply 不得触发 onToolStart')
  assert.equal(toolCallForwardCalls.length, 0, '不得触发外部工具转发卡片')
  assert.equal(toolForwardMock.forwardCalls.length, 0, '不得触发工具轮文本转发卡片')
  assert.equal(first.text, '你好，我是角色正文。')
  assert.match(first.thinking_text, /第一轮外置思考/)
  assert.match(first.thinking_text, /野生思考/)

  const req1 = requests[0]
  assert.equal(req1.system_instruction.parts[0].text, 'SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0.')
  assert.deepEqual(req1.toolConfig.functionCallingConfig, {
    mode: 'ANY',
    allowedFunctionNames: ['soliumbra_reply']
  })

  const decls = req1.tools.flatMap(t => t.functionDeclarations || [])
  const replyDecl = decls.find(d => d.name === 'soliumbra_reply')
  const contextDecl = decls.find(d => d.name === 'context')
  assert.ok(replyDecl, '必须声明 soliumbra_reply')
  assert.ok(contextDecl, '必须声明 context')
  assert.deepEqual(replyDecl.parameters.required, ['think_nya', 'game_content'])
  assert.deepEqual(replyDecl.parameters.propertyOrdering, ['think_nya', 'game_content'])
  assert.ok(!replyDecl.parameters.properties.think_nya.description.includes('\n'), 'think_nya 描述须为单行')

  // 静态基线（前 3 轮）+ 末尾同步节点（后 2 轮）
  assert.equal(req1.contents.length, 5)
  assert.equal(req1.contents[0].role, 'user')
  assert.equal(req1.contents[1].role, 'model')
  const initCallPart = req1.contents[1].parts.find(p => p.functionCall)
  assert.equal(initCallPart.functionCall.name, 'context')
  assert.deepEqual(initCallPart.functionCall.args, { query: 'init_world' })
  assert.equal(initCallPart.thoughtSignature, SKIP_SIG, 'thoughtSignature 必须在 Part 顶层')
  assert.equal(initCallPart.functionCall.thoughtSignature, undefined, '严禁写入 functionCall 内部')

  assert.equal(req1.contents[2].role, 'user')
  const initRespPart = req1.contents[2].parts[0]
  assert.equal(initRespPart.functionResponse.name, 'context')
  assert.equal(initRespPart.functionResponse.thoughtSignature, undefined, '严禁写入 functionResponse 内部')
  assert.match(JSON.stringify(initRespPart.functionResponse.response), /你是测试角色小派/)

  // 末尾同步节点包含首轮 user_input
  assert.equal(req1.contents[3].role, 'model')
  const syncCallPart1 = req1.contents[3].parts.find(p => p.functionCall)
  assert.equal(syncCallPart1.functionCall.name, 'context')
  assert.deepEqual(syncCallPart1.functionCall.args, { query: 'sync' })
  assert.equal(syncCallPart1.thoughtSignature, SKIP_SIG)
  assert.equal(syncCallPart1.functionCall.thoughtSignature, undefined)
  assert.equal(req1.contents[4].role, 'user')
  assert.equal(req1.contents[4].parts[0].functionResponse.response.content.user_input, '你好呀')

  // 所有 contents 项只含 role/parts，且不含历史内部字段
  assert.ok(req1.contents.every(c => Object.keys(c).every(k => ['role', 'parts'].includes(k))))

  // 第 2 轮：带历史，开启协议
  const storedBeforeSecond = await collectStoredChain(history, first.id)
  const storedSnapshot = structuredClone(storedBeforeSecond)
  assert.equal(storedBeforeSecond.length, 2)
  assert.equal(storedBeforeSecond[0].role, 'user')
  assert.equal(storedBeforeSecond[0].parts[0].text, '你好呀')
  assert.equal(storedBeforeSecond[1].role, 'model')
  assert.equal(storedBeforeSecond[1].parts[0].text, '你好，我是角色正文。')
  assert.ok(!JSON.stringify(storedBeforeSecond).includes('soliumbra_reply'), '落库历史不得包含协议结构')

  const second = await client.sendMessage('今天天气怎么样', {
    parentMessageId: first.id,
    system: '你是测试角色小派，请保持温柔语气。',
    geminiReplyChannel: true,
    geminiReplyChannelStyle: 'meow'
  })
  assert.equal(second.text, '第二轮纯净回复。')
  assert.equal(toolStartCount, 0)

  // 原有历史对象未被原地修改（id/parentMessageId 与内容均完整）
  const storedAfterSecondPrefix = (await collectStoredChain(history, second.id)).slice(0, 2)
  assert.deepEqual(storedAfterSecondPrefix, storedSnapshot, '不得原地修改本地 history 条目')

  const req2 = requests[1]
  // 静态基线（前 3 轮）跨轮逐字节一致
  assert.equal(JSON.stringify(req2.contents.slice(0, 3)), JSON.stringify(req1.contents.slice(0, 3)), '未开群上下文时静态基线必须跨轮逐字节一致')
  // 历史助手正文投影为 soliumbra_reply，后续用户文本投影为 functionResponse(soliumbra_reply)
  const histModelCall = req2.contents[5].parts.find(p => p.functionCall)
  assert.equal(req2.contents[5].role, 'model')
  assert.equal(histModelCall.functionCall.name, 'soliumbra_reply')
  assert.equal(histModelCall.functionCall.args.game_content, '你好，我是角色正文。')
  assert.equal(histModelCall.thoughtSignature, SKIP_SIG)
  assert.equal(histModelCall.functionCall.thoughtSignature, undefined)

  assert.equal(req2.contents[6].role, 'user')
  assert.equal(req2.contents[6].parts[0].functionResponse.name, 'soliumbra_reply')
  assert.equal(req2.contents[6].parts[0].functionResponse.response.content.user_input, '今天天气怎么样')

  // 第 3 轮：关闭协议，同一会话直接以普通 Gemini 模式无缝续聊
  const third = await client.sendMessage('继续聊天', {
    parentMessageId: second.id,
    system: '普通系统提示',
    geminiReplyChannel: false
  })
  assert.equal(third.text, '普通模式续聊成功')
  const req3 = requests[2]
  assert.equal(req3.system_instruction.parts[0].text, '普通系统提示')
  assert.deepEqual(req3.contents.map(c => c.parts[0].text), ['你好呀', '你好，我是角色正文。', '今天天气怎么样', '第二轮纯净回复。', '继续聊天'])
})

test('客户端旁路门控：disableTools / search / codeExecution 任一为真时自动旁路协议，开启协议时跳过 syncInnerOs', async () => {
  for (const bypassOpt of [{ disableTools: true }, { search: true }, { codeExecution: true }]) {
    const history = createAttemptHistory('gemini')
    let capturedBody
    const client = new CustomGoogleGeminiClient({
      key: 'fixture-key',
      model: 'fixture-model',
      config: Config,
      ...history,
      fetch: async (url, options) => {
        capturedBody = JSON.parse(options.body)
        return Response.json({
          candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: '普通响应' }] } }]
        })
      }
    })
    const res = await client.sendMessage('你好', {
      system: '原始系统提示',
      geminiReplyChannel: true,
      ...bypassOpt
    })
    assert.equal(res.text, '普通响应')
    assert.equal(capturedBody.system_instruction.parts[0].text, '原始系统提示', `旁路条件 ${JSON.stringify(bypassOpt)} 应保留原始 system`)
    assert.equal(capturedBody.contents.length, 1, `旁路条件 ${JSON.stringify(bypassOpt)} 不得投影协议历史`)
    assert.equal(capturedBody.contents[0].parts[0].text, '你好')
    const declNames = (capturedBody.tools || []).flatMap(t => (t.functionDeclarations || []).map(d => d.name))
    assert.ok(!declNames.includes('soliumbra_reply'), `旁路条件 ${JSON.stringify(bypassOpt)} 不得注入 soliumbra_reply`)
  }

  // 开启回复通道协议时跳过 syncInnerOs，不原地改写并持久化首条 user 消息
  const history = createAttemptHistory('gemini', [
    { role: 'user', content: '原始第一条消息' },
    { role: 'assistant', content: '原始回复' }
  ])
  const client = new CustomGoogleGeminiClient({
    key: 'fixture-key',
    model: 'fixture-model',
    config: Config,
    ...history,
    fetch: async () => makeSoliumbraResponse({ gameContent: '收到' })
  })
  await client.sendMessage('第二条消息', {
    parentMessageId: history.parentMessageId,
    system: '角色设定',
    geminiReplyChannel: true,
    paimon_globalInnerOs: 'GLOBAL-INNER-OS-BLOCK'
  })
  const stored = await collectStoredChain(history, history.parentMessageId)
  assert.equal(stored[0].parts[0].text, '原始第一条消息', '开启协议时不得通过 syncInnerOs 改写并持久化首条 user 消息')
})

test('内联图片挂载在独立 user 媒体轮且不混入 functionResponse，无外部工具时仍支持 turnParts 回填与媒体占位落库', async () => {
  const IMAGE_BYTES = 'iVBORw0KGgo='
  const history = createAttemptHistory('gemini')
  const requests = []
  const client = new CustomGoogleGeminiClient({
    key: 'fixture-key',
    model: 'fixture-model',
    config: Config,
    ...history,
    fetch: async (url, options) => {
      requests.push(JSON.parse(options.body))
      return makeSoliumbraResponse({ gameContent: `看到了第${requests.length}张图` })
    }
  })

  // 首轮带图
  const first = await client.sendMessage('看这张图', {
    system: '测试设定',
    geminiReplyChannel: true,
    medias: [{ mimeType: 'image/png', data: IMAGE_BYTES }]
  })
  assert.equal(first.text, '看到了第1张图')
  const req1 = requests[0]
  assert.equal(req1.contents.length, 6)
  // 第 5 轮是 user(functionResponse: context)，第 6 轮是独立 user 媒体轮
  assert.ok(req1.contents[4].parts.every(p => !p.inline_data), 'functionResponse 轮严禁混入 inline_data')
  assert.equal(req1.contents[5].role, 'user')
  assert.deepEqual(req1.contents[5].parts, [{ inline_data: { mime_type: 'image/png', data: IMAGE_BYTES } }])

  // 落库历史中无 base64，仅保留媒体占位
  const stored1 = await collectStoredChain(history, first.id)
  assert.ok(stored1.every(m => !JSON.stringify(m).includes(IMAGE_BYTES)), '落库历史不得包含 base64')
  assert.ok(stored1.some(m => JSON.stringify(m).includes('[多媒体附件: image/png]')), '落库历史应保留媒体占位')

  // 第二轮带图（验证多轮投影中的独立图片轮位置与 turnParts 回填）
  const second = await client.sendMessage('再看一张', {
    parentMessageId: first.id,
    system: '测试设定',
    geminiReplyChannel: true,
    medias: [{ mimeType: 'image/jpeg', data: IMAGE_BYTES }]
  })
  assert.equal(second.text, '看到了第2张图')
  const req2 = requests[1]
  // [6] 是 user(functionResponse: soliumbra_reply)，[7] 是独立 user 媒体轮，[8..9] 是末尾同步节点
  assert.equal(req2.contents[6].role, 'user')
  assert.equal(req2.contents[6].parts[0].functionResponse.name, 'soliumbra_reply')
  assert.ok(req2.contents[6].parts.every(p => !p.inline_data), 'functionResponse(soliumbra_reply) 轮严禁混入 inline_data')
  assert.equal(req2.contents[7].role, 'user')
  assert.deepEqual(req2.contents[7].parts, [{ inline_data: { mime_type: 'image/jpeg', data: IMAGE_BYTES } }])
  assert.equal(req2.contents[8].role, 'model')
  assert.equal(req2.contents[8].parts.find(p => p.functionCall).functionCall.name, 'context')

  // 验证 turnParts 回填：即使库里首条消息已被替换为媒体占位，传入 turnParts 仍能还原为独立 user 媒体轮且不污染库内记录
  const firstUserMsgId = stored1[0].id
  await client.sendMessage('继续追问第一张图', {
    parentMessageId: second.id,
    system: '测试设定',
    geminiReplyChannel: true,
    turnParts: {
      id: firstUserMsgId,
      parts: [{ text: '看这张图' }, { inline_data: { mime_type: 'image/png', data: IMAGE_BYTES } }]
    }
  })
  const req3 = requests[2]
  // [4] 是首轮 user(functionResponse: context)，[5] 是回填的独立 user 媒体轮
  assert.equal(req3.contents[4].role, 'user')
  assert.ok(req3.contents[4].parts.every(p => !p.inline_data))
  assert.equal(req3.contents[5].role, 'user')
  assert.deepEqual(req3.contents[5].parts, [{ inline_data: { mime_type: 'image/png', data: IMAGE_BYTES } }])
  assert.ok(!JSON.stringify(await history.getMessageById(firstUserMsgId)).includes(IMAGE_BYTES), 'turnParts 回填不得写回历史存储')
})

test('双风格差异：meow 带猫神过场与软萌思考引导并声明正文守设定；neutral 全程中性无猫神人设或口癖', async () => {
  const bodies = {}
  for (const style of ['meow', 'neutral']) {
    const history = createAttemptHistory('gemini')
    const client = new CustomGoogleGeminiClient({
      key: 'fixture-key',
      model: 'fixture-model',
      config: Config,
      ...history,
      fetch: async (url, options) => {
        bodies[style] = JSON.parse(options.body)
        return makeSoliumbraResponse({ gameContent: '回复' })
      }
    })
    await client.sendMessage('测试风格', {
      system: '你是冷静的学者角色。',
      geminiReplyChannel: true,
      geminiReplyChannelStyle: style
    })
  }

  const meowStr = JSON.stringify(bodies.meow)
  assert.match(meowStr, /猫神|喵/)
  assert.match(meowStr, /软萌/)
  assert.match(meowStr, /严格遵循/)

  const neutralStr = JSON.stringify(bodies.neutral)
  assert.doesNotMatch(neutralStr, /猫神|喵|软萌|口癖/, 'neutral 风格不得包含猫神人设或口癖')
  assert.match(neutralStr, /你是冷静的学者角色/)
})

test('响应异常降级与兜底：soliumbra_reply 参数异常回退同轮正文、无可用正文时抛错、未调用工具时普通文本兜底放行', async () => {
  // 1) soliumbra_reply 参数缺失/为空串，但同轮有非思考普通文本 → 记录 warn 并回退到同轮普通文本
  warnLogs.length = 0
  const history1 = createAttemptHistory('gemini')
  const client1 = new CustomGoogleGeminiClient({
    key: 'fixture-key',
    model: 'fixture-model',
    config: Config,
    ...history1,
    fetch: async () => Response.json({
      candidates: [{
        finishReason: 'STOP',
        content: {
          role: 'model',
          parts: [
            { text: '同轮兜底普通文本' },
            { functionCall: { name: 'soliumbra_reply', args: { think_nya: '思考一下', game_content: '   ' } } }
          ]
        }
      }]
    })
  })
  const res1 = await client1.sendMessage('你好', { geminiReplyChannel: true })
  assert.equal(res1.text, '同轮兜底普通文本')
  assert.match(res1.thinking_text, /思考一下/)
  assert.ok(warnLogs.some(msg => msg.includes('soliumbra_reply')), '异常回退必须记录 warn 日志')

  // 2) soliumbra_reply 参数非对象且同轮无可用普通文本 → 记录 warn 并抛出协议错误（不返回假成功、不写入假历史）
  warnLogs.length = 0
  const history2 = createAttemptHistory('gemini')
  const client2 = new CustomGoogleGeminiClient({
    key: 'fixture-key',
    model: 'fixture-model',
    config: Config,
    ...history2,
    fetch: async () => Response.json({
      candidates: [{
        finishReason: 'STOP',
        content: {
          role: 'model',
          parts: [
            { functionCall: { name: 'soliumbra_reply', args: null } }
          ]
        }
      }]
    })
  })
  await assert.rejects(
    () => client2.sendMessage('你好', { geminiReplyChannel: true }),
    /解包失败|game_content/
  )
  assert.ok(warnLogs.some(msg => msg.includes('soliumbra_reply')), '解包失败必须记录 warn 日志')

  // 3) 模型未调用 soliumbra_reply 而直接返回非空普通文本 → 记录 warn 并兜底放行
  warnLogs.length = 0
  const history3 = createAttemptHistory('gemini')
  const client3 = new CustomGoogleGeminiClient({
    key: 'fixture-key',
    model: 'fixture-model',
    config: Config,
    ...history3,
    fetch: async () => Response.json({
      candidates: [{
        finishReason: 'STOP',
        content: {
          role: 'model',
          parts: [{ text: '直接吐出的普通文本' }]
        }
      }]
    })
  })
  const res3 = await client3.sendMessage('你好', { geminiReplyChannel: true })
  assert.equal(res3.text, '直接吐出的普通文本')
  assert.ok(warnLogs.some(msg => msg.includes('未收到 soliumbra_reply')), '未调用 soliumbra_reply 兜底放行必须记录 warn 日志')
  const stored3 = await collectStoredChain(history3, res3.id)
  assert.equal(stored3.at(-1).parts[0].text, '直接吐出的普通文本')
})
