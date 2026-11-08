/**
 * 锅巴「粘贴导入 MCP 服务器」的保存链路（走真实 setConfigData / getConfigData）
 *
 * 覆盖三件只有接上真实锅巴代码才看得出来的事：
 *  1. 粘贴的条目真的进了 config.json 的 mcpServers，面板重新读出来的行也对得上
 *  2. 导入框自身不落盘（config.json 里没有 mcpServersImport 键），且 getConfigData 回空串——
 *     这是前端「保存成功后自动清空」的唯一依赖
 *  3. 重名 / 非法 JSON 走 Result.error 且配置文件一个字节都不变（整次保存不落地）
 *
 * 与 test/configBaseUrl.test.js 同一套桩：子进程 + cwd 指向临时目录 + mock 掉无关的语音依赖，
 * 配置加载、锅巴读写、写盘都是生产代码。
 *
 * 运行：npm run test:config（或 node --test test/mcpServersImportSave.test.mjs）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const moduleUrl = relativePath => new URL(relativePath, import.meta.url).href

function runGuoba(t, userConfig, action) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgpt-mcp-import-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const configDir = path.join(cwd, 'plugins', 'chatgpt-plugin', 'config')
  fs.mkdirSync(configDir, { recursive: true })
  const configFile = path.join(configDir, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify(userConfig))

  const script = `
    import { mock } from 'node:test'
    globalThis.logger = { info() {}, warn() {}, error: (...args) => console.error(...args) }
    globalThis.redis = { get: async () => null }
    // 仅隔离无关的语音依赖，配置与锅巴读写均执行生产代码
    mock.module(${JSON.stringify(moduleUrl('../utils/tts.js'))}, {
      namedExports: { speakers: [], vits_emotion_map: [] }
    })
    mock.module(${JSON.stringify(moduleUrl('../utils/tts/microsoft-azure.js'))}, {
      namedExports: { supportConfigurations: [] }
    })
    const { Config } = await import(${JSON.stringify(moduleUrl('../utils/config.js'))})
    const { supportGuoba } = await import(${JSON.stringify(moduleUrl('../guoba.support.js'))})
    const guoba = supportGuoba().configInfo
    // 与锅巴前端同款用法：Result 返回对象，不抛异常
    const Result = {
      ok: (result, message) => ({ ok: true, message }),
      error: message => ({ ok: false, message })
    }
    const returned = await (async () => {
      ${action}
    })()
    process.stdout.write(JSON.stringify({ returned, displayed: await guoba.getConfigData() }))
    process.exit(0)
  `

  const stdout = execFileSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', script], {
    cwd, encoding: 'utf8', timeout: 20000
  })
  return {
    ...JSON.parse(stdout),
    written: JSON.parse(fs.readFileSync(configFile, 'utf8'))
  }
}

const BOX_JSON = JSON.stringify({ mcpServers: { box: { url: 'https://mcp.box.simular.ai/mcp' } } })
const EXISTING_BOX = JSON.stringify({ mcpServers: { box: { type: 'http', url: 'https://old.test/mcp' } } })

test('粘贴导入后条目写进 config.json，面板读得回来，导入框回空串且不落盘', t => {
  const { returned, displayed, written } = runGuoba(t, { enableMcp: false }, `
    return await guoba.setConfigData({ mcpServers: [], mcpServersImport: ${JSON.stringify(BOX_JSON)} }, { Result })
  `)

  assert.equal(returned.ok, true)
  assert.match(returned.message, /已导入 MCP 服务器：box/)

  // 写盘：条目在，且缺 type 有 url 时按 http 推断
  assert.deepEqual(JSON.parse(written.mcpServers).mcpServers.box, {
    enabled: true,
    type: 'http',
    url: 'https://mcp.box.simular.ai/mcp'
  })
  // 导入框是瞬时字段，不进配置文件
  assert.equal(Object.hasOwn(written, 'mcpServersImport'), false)
  // 不自动打开「通用 MCP 协议」：saveDiff 只写差异，未改动时这个键不会出现在文件里
  assert.equal(written.enableMcp ?? false, false)

  // 面板：行可见、导入框为空（前端保存成功后靠这个回填来清空输入框）
  assert.equal(displayed.mcpServersImport, '')
  assert.equal(displayed.mcpServers.length, 1)
  assert.equal(displayed.mcpServers[0].name, 'box')
  assert.equal(displayed.mcpServers[0].type, 'http')
})

test('重名时整次保存失败：返回错误、点名条目、配置文件不变', t => {
  const { returned, displayed } = runGuoba(t, { mcpServers: EXISTING_BOX }, `
    return await guoba.setConfigData({
      mcpServers: [{ name: 'box', type: 'http', url: 'https://old.test/mcp', enabled: true }],
      mcpServersImport: ${JSON.stringify(BOX_JSON)}
    }, { Result })
  `)

  assert.equal(returned.ok, false)
  assert.match(returned.message, /MCP 服务器导入失败/)
  assert.match(returned.message, /条目 "box" 已存在/)
  // 没被覆盖：原 url 还在
  assert.equal(displayed.mcpServers[0].url, 'https://old.test/mcp')
})

test('非法 JSON 时返回错误并保留原配置', t => {
  const { returned, displayed, written } = runGuoba(t, { mcpServers: EXISTING_BOX }, `
    return await guoba.setConfigData({ mcpServersImport: '{ "mcpServers": { "box": ' }, { Result })
  `)

  assert.equal(returned.ok, false)
  assert.match(returned.message, /不是合法的 mcpServers JSON/)
  assert.deepEqual(JSON.parse(written.mcpServers).mcpServers.box, { type: 'http', url: 'https://old.test/mcp' })
  assert.equal(displayed.mcpServers.length, 1)
})

test('已有条目与粘贴条目并存：现有在前，新条目追加在后', t => {
  const newJson = JSON.stringify({ mcpServers: { foo: { command: 'node', type: 'stdio' } } })
  const { returned, written } = runGuoba(t, { mcpServers: EXISTING_BOX }, `
    return await guoba.setConfigData({
      mcpServers: [{ name: 'box', type: 'http', url: 'https://old.test/mcp', enabled: true }],
      mcpServersImport: ${JSON.stringify(newJson)}
    }, { Result })
  `)

  assert.equal(returned.ok, true)
  const saved = JSON.parse(written.mcpServers).mcpServers
  assert.deepEqual(Object.keys(saved), ['box', 'foo'])
  assert.equal(saved.foo.command, 'node')
  assert.equal(saved.foo.type, 'stdio')
})
