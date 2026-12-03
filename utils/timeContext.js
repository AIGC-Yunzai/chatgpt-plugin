/**
 * 现实时间与对话时间线的纯函数构造与非破坏性尾部拼接。
 *
 * 将每轮变化的时间上下文从 systemPrompt 下沉至请求尾部，保持静态系统提示与前缀缓存稳定，
 * 且仅作用于出站请求副本，绝不原地修改共享输入数组或污染 Redis 会话历史。
 */

/**
 * 构造本轮时间上下文文本块（与原 mergeSystemPrompt 口径一致，不含前导换行）。
 * @param {number[] | undefined} replyTimestamps
 * @param {(date: Date) => string} formatDateFn
 * @param {Date} [now]
 * @returns {string}
 */
export function buildTimeContext(replyTimestamps, formatDateFn, now = new Date()) {
  let block = `Current time: ${formatDateFn(now)}.`
  if (Array.isArray(replyTimestamps) && replyTimestamps.length > 0) {
    block += '\nConversation timeline:\n' + replyTimestamps.map(ts => `- ${formatDateFn(new Date(ts))}`).join('\n')
  }
  return block
}

function normalizeTimeContext(timeContext) {
  return typeof timeContext === 'string' && timeContext.trim() ? timeContext : ''
}

function appendTextBlock(base, suffix) {
  if (!base) return suffix
  return `${base}\n\n${suffix}`
}

function appendToContentField(content, suffix, textBlockType = 'text', matchTypes = ['text']) {
  if (typeof content === 'string') {
    return appendTextBlock(content, suffix)
  }
  if (Array.isArray(content)) {
    const next = structuredClone(content)
    for (let i = next.length - 1; i >= 0; i--) {
      const part = next[i]
      if (part && matchTypes.includes(part.type) && typeof part.text === 'string') {
        part.text = appendTextBlock(part.text, suffix)
        return next
      }
    }
    next.push({ type: textBlockType, text: suffix })
    return next
  }
  return content
}

/**
 * 通用骨架：校验非空时间块 → 倒序定位最后一条匹配消息 → 仅克隆目标消息并交给 mutateTarget 修改。
 * 不原地修改输入数组或其中任何元素，避免多轮工具调用重复拼接或污染历史。
 */
function appendToLastMatchingMessage(list, timeContext, isTarget, mutateTarget) {
  const suffix = normalizeTimeContext(timeContext)
  if (!suffix || !Array.isArray(list) || list.length === 0) return list

  let targetIdx = -1
  for (let i = list.length - 1; i >= 0; i--) {
    if (isTarget(list[i])) {
      targetIdx = i
      break
    }
  }
  if (targetIdx < 0) return list

  const next = list.slice()
  next[targetIdx] = mutateTarget(list[targetIdx], suffix)
  return next
}

/**
 * 非回复通道的普通 Gemini：在出站 contents 副本的最后一条普通 user 消息末尾附加时间上下文
 * （跳过 functionResponse 工具返回轮）。
 */
export function appendTimeContextToGeminiContents(contents, timeContext) {
  return appendToLastMatchingMessage(
    contents,
    timeContext,
    turn => turn?.role === 'user' && !(Array.isArray(turn.parts) && turn.parts.some(p => p?.functionResponse)),
    (turn, suffix) => {
      const target = structuredClone(turn)
      target.parts = Array.isArray(target.parts) ? target.parts : []
      let appended = false
      for (let i = target.parts.length - 1; i >= 0; i--) {
        const part = target.parts[i]
        if (part && part.thought !== true && typeof part.text === 'string') {
          part.text = appendTextBlock(part.text, suffix)
          appended = true
          break
        }
      }
      if (!appended) target.parts.push({ text: suffix })
      return target
    }
  )
}

/**
 * Claude Messages API：在出站 messages 副本的最后一条普通 user 消息末尾附加时间上下文
 * （跳过含 tool_result 的工具回调轮）。
 */
export function appendTimeContextToClaudeMessages(messages, timeContext) {
  return appendToLastMatchingMessage(
    messages,
    timeContext,
    msg => msg?.role === 'user' && !(Array.isArray(msg.content) && msg.content.some(block => block?.type === 'tool_result')),
    (msg, suffix) => ({ ...msg, content: appendToContentField(msg.content, suffix, 'text', ['text']) })
  )
}

/**
 * OpenAI Chat Completions API：在出站 messages 副本的最后一条 user 消息末尾附加时间上下文
 * （role === 'tool' 的工具返回天然跳过）。
 */
export function appendTimeContextToOpenAIMessages(messages, timeContext) {
  return appendToLastMatchingMessage(
    messages,
    timeContext,
    msg => msg?.role === 'user',
    (msg, suffix) => ({ ...msg, content: appendToContentField(msg.content, suffix, 'text', ['text']) })
  )
}

/**
 * OpenAI Responses API：在出站 input 副本的最后一条普通 user 消息末尾附加时间上下文
 * （跳过 function_call_output；若为 responsesStore === true 的纯工具返回轮则安全跳过）。
 */
export function appendTimeContextToResponsesInput(input, timeContext) {
  const suffix = normalizeTimeContext(timeContext)
  if (!suffix) return input
  if (typeof input === 'string') return appendTextBlock(input, suffix)
  return appendToLastMatchingMessage(
    input,
    suffix,
    item => item?.role === 'user' && item?.type !== 'function_call_output',
    (item, text) => ({ ...item, content: appendToContentField(item.content, text, 'input_text', ['input_text', 'text']) })
  )
}
