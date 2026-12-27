import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@deepseek-ai/dsh-commands'
import LlmRuntime, { createAssistantMessage, createUserMessage, type GenerateOptions, type Message } from '@deepseek-ai/dsh-llm'
import * as plugin from '../../src/index.ts'
import { createNativeHostServices } from '../../src/host/native-services.ts'
import { createCoreHostHelpers } from '../../src/host/services.ts'
import { mountMcpBridgeController } from '../../src/host/plugin-wiring.ts'
import { teardownBridgeState } from '../../src/host/mcp-bridge.ts'
import { resolveConfig } from '../../src/common/config.ts'
import { sandboxEnv } from '../helpers/sandbox-env.ts'

// The isolated registry has no session-title-llm plugin to declare its request purpose.
declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { 'session-title': true }
}

function isolated(t: TestContext) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'agy-native-integration-'))
  const env = { ...process.env }
  sandboxEnv(dir)
  for (const key of Object.keys(process.env)) if (key.startsWith('DSH_AGY_')) delete process.env[key]
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]
    Object.assign(process.env, env)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('switch is restart-only in both directions, leaving managed overrides intact', t => {
  isolated(t)
  const ctx = {} as Context
  const managed = createCoreHostHelpers(ctx, {}, () => {})
  managed.setOverride('transport', 'cli')
  managed.setOverride('runtimeMode', 'official_native')
  assert.equal(managed.getConfig().runtimeMode, 'managed')
  assert.equal(managed.getPendingRuntimeMode(), 'official_native')
  const native = createNativeHostServices(ctx, {})
  t.after(() => { native.acpPool.dispose(); native.backgroundWakeup.dispose() })
  assert.equal(native.getPendingRuntimeMode(), undefined)
  assert.equal(native.getConfig().transport, 'acp')
  native.setOverride('runtimeMode', 'managed')
  assert.equal(native.getConfig().runtimeMode, 'official_native')
  assert.equal(native.getPendingRuntimeMode(), 'managed')
  assert.equal(native.getConfig().transport, 'acp')
  assert.equal(resolveConfig({}).transport, 'cli')
})

// A real subprocess, but only stdio JSON-RPC. Never use an installed agy or network account.
function fakeCli(dir: string) {
  const bin = join(dir, 'native-mock.mjs')
  fs.writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const record = data => appendFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify(data) + '\\n')
const send = payload => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...payload})+'\\n')
record({cmd:process.argv[2], proxy: Object.keys(process.env).some(k => /^(https?|all)_proxy$/i.test(k)), leaked: ['GEMINI_API_KEY','GOOGLE_API_KEY','CLOUD_CODE_URL','GEMINI_CLI_HOME','GOOGLE_GEMINI_BASE_URL'].some(k=>k in process.env)})
if (process.argv[2] === '--version') { console.log('1.5.26'); process.exit(0) }
if (process.argv[2] === 'models') { console.log('gemini-4-hydrogen'); process.exit(0) }
if (process.argv[2] !== 'acp') process.exit(22)
let turns = 0
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line)
  record({method,sid:params?.sessionId,servers:params?.mcpServers?.map(x=>x.name)})
  let result = {}
  if (method === 'initialize') result = {protocolVersion:1}
  if (method === 'session/new') result = {sessionId:'native-sid'}
  if (method === 'session/prompt') {
    send({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'reply-'+(++turns)}}}})
    result = {stopReason:'end_turn',usage:{inputTokens:10,outputTokens:5}}
  }
  if (id != null) send({id,result})
}`, { mode: 0o755 })
  return bin
}

function observeBoundary(t: TestContext, dir: string) {
  const hits: string[] = []
  const forbidden = /agy-accounts|gemini[-_]?(?:api[-_]?)?key|oauth-token|primary-credential|pool\.json|last_check\.timestamp|[\\/](?:settings|hooks|mcp_config)\.json$/i
  for (const key of ['readFileSync', 'writeFileSync', 'readdirSync', 'existsSync', 'statSync'] as const) {
    const original = fs[key]
    t.mock.method(fs, key, (...args: unknown[]) => {
      const path = String(args[0])
      if (path.startsWith(dir) && forbidden.test(path)) hits.push(key + ':' + path.slice(dir.length))
      return Reflect.apply(original, fs, args)
    })
  }
  for (const key of ['spawn', 'spawnSync', 'execFile', 'execFileSync'] as const) {
    const original = childProcess[key]
    t.mock.method(childProcess, key, (...args: unknown[]) => {
      if (/security|keychain|keyring|cmdkey/.test(String(args[0]))) { hits.push('credential tool'); throw new Error('credential tool') }
      return Reflect.apply(original, childProcess, args)
    })
  }
  // undici.fetch is imported separately from globalThis.fetch by managed services.
  // Intercept the transport as well. Listening on loopback is not an outbound connection.
  t.mock.method(Socket.prototype, 'connect', () => { hits.push('connect'); throw new Error('unexpected connection') })
  t.mock.method(globalThis, 'fetch', () => { hits.push('fetch'); throw new Error('unexpected network') })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  return hits
}

test('native Cordis activation owns the provider and command across disable, unload and reload', async t => {
  const dir = isolated(t)
  const hits = observeBoundary(t, dir)
  const ctx = new Context()
  const agent = {} as Parameters<typeof ctx.commands.list>[0]
  const agyBin = fakeCli(dir)
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(Commands)
    for (const enabled of [true, false, true]) {
      const fiber = ctx.plugin(plugin, {
        runtimeMode: 'official_native', enabled, agyBin, bootProbeEnabled: false, mcpBridge: false, allowAuxiliary: false,
      })
      await fiber
      assert.deepEqual(ctx.commands.list(agent).map(command => command.name), ['agy'])
      assert.equal(ctx.commands.find(agent, 'agy')?.recordInput, false)
      assert.deepEqual(ctx.llm.listProviders().map(provider => provider.id), enabled ? ['antigravity'] : [])
      if (enabled) {
        const [model] = await ctx.llm.listModels('antigravity')
        assert.ok(model)
        assert.equal((await ctx.llm.resolveModelInfo('antigravity', model.id)).id, model.id)
        const stream = ctx.llm.stream({
          provider: 'antigravity', model: model.id, purpose: 'session-title',
          messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'title' }] })],
        })
        const chunks = []
        for await (const chunk of stream) chunks.push(chunk)
        assert.equal(chunks.length, 1)
        const finish = chunks[0]
        assert.ok(finish?.type === 'finish' && finish.reason.kind === 'error')
        assert.equal(finish.reason.failure.code, 'AUX_DISABLED')
      }
      await fiber.dispose()
      assert.deepEqual(ctx.llm.listProviders(), [])
      assert.deepEqual(ctx.commands.list(agent), [])
    }
    assert.equal(fs.existsSync(join(dir, 'events')), false, 'disabled boot probes must not start agy')
    assert.deepEqual(hits, [])
  } finally {
    await ctx.fiber.dispose()
  }
})

test('native adapter runs two real ACP turns with session MCP and no managed reads or writes', { timeout: 15_000 }, async t => {
  const dir = isolated(t)
  const bin = fakeCli(dir)
  const sid = 'test-session'
  const agent = {session: {id: sid}}
  const schemas = [{ name: 'send_message', description: 'Send', parameters: { type: 'object' } }]
  const ctx = { get: (name: string) => {
    if (name === 'agents') return { get: () => agent }
    if (name === 'tools') return { schemas: () => schemas }
    return undefined
  } } as unknown as Context
  Object.assign(process.env, { GEMINI_CLI_HOME: join(dir, 'agy-accounts'), GEMINI_API_KEY: 'fake', GOOGLE_API_KEY: 'fake', CLOUD_CODE_URL: 'https://invalid.test' })
  process.env.HTTPS_PROXY = 'http://proxy.invalid:3128'
  process.env.ALL_PROXY = 'socks5://proxy.invalid:1080'
  const hits = observeBoundary(t, dir)
  const s = createNativeHostServices(ctx, { agyBin: bin, workspaceRoot: dir, mcpBridge: true, forwardSystemPrompt: true, permissionMode: 'auto' })
  let disposed = false
  try {
    mountMcpBridgeController(ctx, s, 'bridge.mjs', () => disposed)
    await s.resolveVersion()
    await s.catalog.forceRefresh()
    assert.equal(s.adapter.providerInfo('antigravity').name, 'Antigravity (agy CLI)')
    await s.adapter.listModels('antigravity')
    const model = 'gemini-4-hydrogen'
    await s.adapter.resolveModel('antigravity', model)
    const messages: Message[] = []
    for (const n of [1, 2]) {
      const controller = new AbortController()
      const signal = controller.signal
      s.bridgeSteps.capture({agent, signal, toolSet: {view: () => new Map(schemas.map(tool => [tool.name, tool]))}})
      messages.push(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: `task ${n}` }] }))
      const opts: GenerateOptions = {
        provider: 'antigravity' as GenerateOptions['provider'], model, sessionId: sid as GenerateOptions['sessionId'],
        tools: schemas, messages, signal,
      }
      const chunks = []
      for await (const chunk of s.adapter.stream(opts)) chunks.push(chunk)
      assert.match(JSON.stringify(chunks), new RegExp(`reply-${n}`))
      messages.push(createAssistantMessage({ source: { provider: 'antigravity', model }, content: [{ type: 'text', text: `reply-${n}` }] }))
      controller.abort()
    }
    const events = fs.readFileSync(join(dir, 'events'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(events.filter(e => e.cmd).map(e => e.cmd), ['--version','models','acp'])
    assert.equal(events.some(e => e.leaked), false)
    assert.deepEqual(events.filter(e => e.proxy).map(e => e.cmd), [])
    assert.equal(events.filter(e => e.method === 'session/new').length, 1)
    assert.match(events.find(e => e.method === 'session/new').servers[0], /^dsh-tools-/)
    assert.deepEqual(events.filter(e => e.method === 'session/prompt').map(e => e.sid), ['native-sid','native-sid'])
    assert.ok(fs.existsSync(join(dir, 'agy-link', 'official-native', 'sessions.json')))
  } finally {
    disposed = true
    s.backgroundWakeup.dispose()
    s.acpPool.dispose()
    await teardownBridgeState(s.bridgeState)
  }
  assert.deepEqual(hits, [])
})
