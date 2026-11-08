/**
 * 锅巴「粘贴导入 MCP 服务器」追加纯函数单测
 *
 * 覆盖 utils/mcpServersGuoba.js 的 appendMcpServersImport 与 formatMcpServersForGuoba 的 urlType 选项：
 *  1. 两种粘贴形状：{ mcpServers: {…} } 外壳 与 裸 { box: {…} }
 *  2. 缺 type 且有 url → 推断 http（生态约定）；显式 type 优先（stdio / sse 不被改写）
 *  3. args / env / headers 落成面板的多行文本
 *  4. 重名抛错且点名，已存在的行一个字符都不动（不覆盖、无部分导入）；带空格的同名键也拦住
 *  5. 空白输入无副作用；非法 JSON、单服务器对象、条目值非对象、非法 type、缺 url/command、
 *     空条目表、超 64KB 各自抛错
 *  6. 新条目追加在现有行之后，顺序按粘贴顺序
 *  7. 不传 urlType 时 formatMcpServersForGuoba 仍推断 sse：显示存量无 type 配置的既有行为不变
 *
 * 运行：node --test test/mcpServersImport.test.mjs
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import { appendMcpServersImport, formatMcpServersForGuoba } from '../utils/mcpServersGuoba.js'

const BOX_TEXT = `{
  "mcpServers": {
    "box": {
      "url": "https://mcp.box.simular.ai/mcp"
    }
  }
}`

describe('粘贴导入 MCP 服务器（追加纯函数）', () => {
  test('带 mcpServers 外壳的片段：导入一条，缺 type 且有 url 推断为 http', () => {
    const { rows, imported } = appendMcpServersImport([], BOX_TEXT)

    assert.deepEqual(imported, ['box'])
    assert.equal(rows.length, 1)
    assert.equal(rows[0].name, 'box')
    assert.equal(rows[0].type, 'http')
    assert.equal(rows[0].url, 'https://mcp.box.simular.ai/mcp')
    assert.equal(rows[0].enabled, true)
  })

  test('裸映射（不带 mcpServers 外壳）同样接受', () => {
    const { rows, imported } = appendMcpServersImport([], '{"box": {"url": "https://example.test/mcp"}}')

    assert.deepEqual(imported, ['box'])
    assert.equal(rows[0].type, 'http')
    assert.equal(rows[0].url, 'https://example.test/mcp')
  })

  test('显式 type: stdio 优先，args / env 落成多行文本', () => {
    const text = JSON.stringify({
      mcpServers: {
        local: {
          type: 'stdio',
          command: 'python',
          args: ['-m', 'mcp_server'],
          env: { NAMESPACE: 'default' }
        }
      }
    })

    const { rows } = appendMcpServersImport([], text)

    assert.equal(rows[0].type, 'stdio')
    assert.equal(rows[0].command, 'python')
    assert.equal(rows[0].args, '-m\nmcp_server')
    assert.equal(rows[0].env, 'NAMESPACE=default')
  })

  test('显式 type: sse 不被 http 推断覆盖，headers 落成多行文本', () => {
    const text = JSON.stringify({
      mcpServers: {
        legacy: {
          type: 'sse',
          url: 'https://example.test/sse',
          headers: { Authorization: 'Bearer plain-token' }
        }
      }
    })

    const { rows } = appendMcpServersImport([], text)

    assert.equal(rows[0].type, 'sse')
    assert.equal(rows[0].headers, 'Authorization=Bearer plain-token')
  })

  test('与已有条目重名：抛错点名，已有行原样不动（不覆盖、无部分导入）', () => {
    const existing = [{ name: 'box', type: 'http', url: 'https://old.test/mcp', include: 'read_file' }]
    const snapshot = JSON.parse(JSON.stringify(existing))

    assert.throws(
      () => appendMcpServersImport(existing, BOX_TEXT),
      /条目 "box" 已存在/
    )
    assert.deepEqual(existing, snapshot)
  })

  test('粘贴的键带空格时按去掉空格后的名字判重，不绕开检查', () => {
    const existing = [{ name: 'box', type: 'http', url: 'https://old.test/mcp' }]

    assert.throws(
      () => appendMcpServersImport(existing, '{" box": {"url": "https://new.test/mcp"}}'),
      /条目 "box" 已存在/
    )
  })

  test('一次粘多条时，任一条重名就整批取消，新条目一条也不进', () => {
    const existing = [{ name: 'box', type: 'http', url: 'https://old.test/mcp' }]
    const text = JSON.stringify({
      mcpServers: {
        box: { url: 'https://mcp.box.simular.ai/mcp' },
        foo: { url: 'https://foo.test/mcp' }
      }
    })

    assert.throws(() => appendMcpServersImport(existing, text), /条目 "box" 已存在/)
    assert.equal(existing.length, 1)
    assert.equal(existing.some(row => row.name === 'foo'), false)
  })

  test('无重名时现有行在前、新条目按粘贴顺序追加', () => {
    const existing = [{ name: 'aa', type: 'http', url: 'https://aa.test/mcp' }]
    const text = JSON.stringify({
      mcpServers: {
        bb: { url: 'https://bb.test/mcp' },
        cc: { command: 'node', type: 'stdio' }
      }
    })

    const { rows, imported } = appendMcpServersImport(existing, text)

    assert.deepEqual(imported, ['bb', 'cc'])
    assert.deepEqual(rows.map(row => row.name), ['aa', 'bb', 'cc'])
    assert.equal(rows.length, 3)
  })

  test('空白输入（含 undefined）无副作用，不抛错', () => {
    const existing = [{ name: 'aa', type: 'http', url: 'https://aa.test/mcp' }]

    for (const input of ['', '   \n\t ', undefined, null]) {
      const { rows, imported } = appendMcpServersImport(existing, input)
      assert.deepEqual(imported, [])
      assert.equal(rows, existing)
    }
  })

  test('existingRows 不是数组时按空表处理', () => {
    const { rows } = appendMcpServersImport(undefined, BOX_TEXT)

    assert.equal(rows.length, 1)
    assert.equal(rows[0].name, 'box')
  })

  test('非法 JSON 抛错，且带中文定位', () => {
    assert.throws(
      () => appendMcpServersImport([], '{ "mcpServers": { "box": '),
      /不是合法的 mcpServers JSON/
    )
  })

  test('整段粘单个服务器对象（没写名字）时提示要自己加名字', () => {
    assert.throws(
      () => appendMcpServersImport([], '{"url": "https://mcp.box.simular.ai/mcp", "type": "http"}'),
      /缺少名字作为键/
    )
    // 片段自带 name 字段也属于这种情况，别让它落到「条目 "name" 必须是对象」这种误导性报错
    assert.throws(
      () => appendMcpServersImport([], '{"name": "box", "url": "https://mcp.box.simular.ai/mcp"}'),
      /缺少名字作为键/
    )
  })

  test('条目值不是对象时抛错并给出正确结构', () => {
    assert.throws(
      () => appendMcpServersImport([], '{"box": "https://mcp.box.simular.ai/mcp"}'),
      /条目 "box" 必须是对象/
    )
  })

  test('按最终类型校验必填字段：stdio 缺 command / http 缺 url 各自点名', () => {
    assert.throws(
      () => appendMcpServersImport([], '{"box": {"type": "stdio", "url": "https://x.test/mcp"}}'),
      /条目 "box" 是 stdio 类型，缺少 command/
    )
    assert.throws(
      () => appendMcpServersImport([], '{"box": {"type": "http", "command": "npx"}}'),
      /条目 "box" 是 http 类型，缺少 url/
    )
    // 什么都没写时按推断落到 stdio，报的是 command 缺失
    assert.throws(
      () => appendMcpServersImport([], '{"box": {}}'),
      /条目 "box" 是 stdio 类型，缺少 command/
    )
  })

  test('type 不在 stdio/http/sse 之内时抛错点名，不静默改写', () => {
    assert.throws(
      () => appendMcpServersImport([], '{"box": {"type": "websocket", "url": "https://x.test/mcp"}}'),
      /条目 "box" 的 type 只支持/
    )
  })

  test('与类型不匹配的字段直接拒绝，不让它在保存时被静默丢弃', () => {
    assert.throws(
      () => appendMcpServersImport([], '{"box": {"type": "stdio", "command": "node", "headers": {"A": "b"}}}'),
      /条目 "box" 是 stdio 类型，url 与 headers 只对 http\/sse 生效/
    )
    assert.throws(
      () => appendMcpServersImport([], '{"box": {"type": "stdio", "command": "node", "url": "https://x.test/mcp"}}'),
      /条目 "box" 是 stdio 类型，url 与 headers 只对 http\/sse 生效/
    )
    assert.throws(
      () => appendMcpServersImport([], '{"box": {"type": "http", "url": "https://x.test/mcp", "args": ["-y"]}}'),
      /args 与 env 只对 stdio 生效/
    )
    assert.throws(
      () => appendMcpServersImport([], '{"box": {"url": "https://x.test/mcp", "env": {"TOKEN": "t"}}}'),
      /args 与 env 只对 stdio 生效/
    )
  })

  test('没解析到任何条目时抛错', () => {
    assert.throws(() => appendMcpServersImport([], '{"mcpServers": {}}'), /未解析到任何 MCP 服务器条目/)
  })

  test('超过 64KB 直接拒绝，不做解析', () => {
    const huge = JSON.stringify({ mcpServers: { box: { url: 'https://x.test/' + 'a'.repeat(70000) } } })

    assert.throws(() => appendMcpServersImport([], huge), /导入内容过大/)
  })

  test('不传 urlType 时仍推断 sse：显示存量无 type 配置的既有行为不变', () => {
    const rows = formatMcpServersForGuoba({ box: { url: 'https://example.test/mcp' } })

    assert.equal(rows[0].type, 'sse')
  })
})
