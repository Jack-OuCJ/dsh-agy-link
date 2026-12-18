import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sandboxEnv } from '../../helpers/sandbox-env.ts'
import { defaultConfig, Err } from '../../../src/common/types.ts'
import { AcpSessionPool } from '../../../src/features/acp/pool.ts'
import { runAcpAttempt } from '../../../src/features/acp/run-attempt.ts'
import { RunRegistry } from '../../../src/host/run-registry.ts'
import { SessionStore } from '../../../src/host/sessions.ts'
import { runAgyAttempt } from '../../../src/provider/attempt-outcome.ts'
import type { AttemptDeps, AttemptInput } from '../../../src/provider/attempt.ts'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'agy-official-attempt-'))
  const restore = sandboxEnv(home)
  let pool: AcpSessionPool | undefined
  t.after(() => {
    pool?.dispose()
    restore()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const stats = { acquired: 0, released: 0, cleared: 0, fallback: 0, auth: 0 }
  const deps: AttemptDeps = {
    runs: new RunRegistry(), store: new SessionStore(join(home, 'bindings.json')),
    lastAccountSpawnTime: new Map(), minSpawnIntervalMs: 0,
    acquire: async () => { stats.acquired++; return () => { stats.released++ } },
    clearInFlightPrompt: () => { stats.cleared++ },
    registerActiveRun: () => {}, unregisterActiveRun: () => {}, isSuperseded: () => false,
    clearNetworkStreak: () => {}, noteNetworkFailure: () => 1, dropFailoverBudget: () => {},
    clearRateLimitFailover: () => {}, sharesSingleEgress: () => true,
    ensureFreshToken: async () => { stats.auth++; return false },
    reinstallCredentialSlot: () => { stats.auth++; return false },
    agyVersion: () => { stats.auth++; return null },
  }
  const input: AttemptInput = {
    cfg: { ...defaultConfig(), runtimeMode: 'official_native', transport: 'acp', mcpConfigScope: 'acp' },
    workspaceRoot: home, bin: join(home, 'fake.mjs'), permissionMode: 'auto',
    sessionKey: 'chat', sessionAccountKey: 'chat', persistBinding: true, binding: undefined,
    account: undefined, family: 'google', prompt: 'hello', model: 'gemini-4-neon', activeModel: 'gemini-4-neon',
    signal: undefined, agyOnEvent: undefined, isAux: false, effort: undefined,
    messages: [], addDirs: [], newlySentImageIds: [],
    cliPromptPlan: async () => { stats.fallback++; throw new Error('unexpected CLI fallback') },
  }
  const run = async (patch: Partial<AttemptInput> = {}) => {
    const next = await runAgyAttempt(deps, { ...input, ...patch }).next()
    assert.ok(next.done)
    return next.value
  }
  const openPool = () => pool ??= new AcpSessionPool({ cfg: () => input.cfg, bin: () => input.bin, strays: null })
  return { home, stats, deps, input, run, openPool }
}

test('official dispatch rejects per-request alternate agents before invoking ACP', async t => {
  const { stats, run, deps } = fixture(t)
  deps.runAcp = async () => assert.fail('unexpected agent dispatch')
  await assert.rejects(run({ agent: 'other' }), /agyAgent/)
  assert.equal(stats.acquired, 0)
})

test('official dispatch rejects CLI-only options and never falls back even if the ACP driver is absent or fails', async t => {
  const { stats, deps, run } = fixture(t)
  for (const patch of [{ transport: 'cli' as const }, { agySettings: 'custom.json' }, { jsonSchema: '{}' }]) {
    await assert.rejects(run(patch), /official_native/)
  }
  await assert.rejects(run(), /ACP/)
  assert.equal(stats.acquired, 0)
  deps.runAcp = async () => null
  await assert.rejects(run(), /ACP/)
  deps.runAcp = async () => { throw new Error('driver stopped') }
  await assert.rejects(run(), /driver stopped/)
  assert.deepEqual(stats, { acquired: 2, released: 2, cleared: 6, fallback: 0, auth: 0 })
})

test('official dispatch rejects stale managed routes before credential preflight', async t => {
  const { stats, run } = fixture(t)
  await assert.rejects(run({ account: { id: 'acc_primary' } as NonNullable<AttemptInput['account']> }), /managed/)
  await assert.rejects(run({ routeTier: 'gemini_api_key' }), /managed/)
  assert.equal(stats.auth, 0)
  assert.equal(stats.acquired, 0)
})

test('cancellation racing a late semaphore grant releases once and sends no prompt', async t => {
  const { stats, run, deps } = fixture(t)
  const controller = new AbortController()
  deps.acquire = async () => { controller.abort(); return () => { stats.released++ } }
  deps.runAcp = async () => assert.fail('cancelled while acquiring')
  await assert.rejects(run({ signal: controller.signal }), /aborted/)
  assert.equal(stats.released, 1)
  assert.equal(stats.cleared, 1)
})

// Stdio only. The fake server requires the live bridge descriptor, checks
// ambient isolation and waits for the host's approval response before replying.
function fakeAcp(t: TestContext, scenario = 'ok') {
  const ctx = fixture(t)
  const { deps, input, home } = ctx
  input.cfg.useG1Credits = true
  input.cfg.suppressAgyAutoUpdate = true
  input.cfg.cloudCodeUrl = 'override'
  input.cfg.geminiBaseUrl = 'override'
  input.cfg.proxyUrl = 'override'
  input.cfg.timeoutMs = 5_000
  input.bridgeRoute = 'step'
  input.bridgeTurn = {}
  const events: string[] = []
  input.agyOnEvent = ev => { events.push(ev.kind === 'step' ? ev.stepKind : ev.kind) }
  const settingsDir = join(home, '.gemini', 'antigravity-cli')
  mkdirSync(settingsDir, { recursive: true })
  const settings = join(settingsDir, 'settings.json')
  writeFileSync(settings, '{"useG1Credits":false}')
  writeFileSync(input.bin, `
    import { createInterface } from 'node:readline'
    import { appendFileSync } from 'node:fs'
    const scenario = ${JSON.stringify(scenario)}
    const send = o => console.log(JSON.stringify({jsonrpc:'2.0', ...o}))
    const update = u => send({method:'session/update', params:{sessionId:'sid',update:u}})
    const text = (sessionUpdate, text) => update({sessionUpdate, content:{type:'text',text}})
    let promptId
    createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params,result} = JSON.parse(line)
      if (id === undefined) return
      if (id === 'approval') {
        update({sessionUpdate:'tool_call_update', toolCallId:'call', status:'completed', rawOutput:'ok'})
        text('agent_message_chunk', result.outcome.optionId === 'yes' ? 'done' : 'failed')
        return send({id:promptId, result:{stopReason:'end_turn'}})
      }
      appendFileSync('calls', method + '\\n')
      const reply = result => send({id,result})
      const fail = message => send({id,error:{code:-32001,message}})
      if (method === 'initialize') {
        if (process.argv[2] !== 'acp' || process.argv.includes('-p')) return fail('wrong transport')
        for (const key of ['GEMINI_API_KEY','CLOUD_CODE_URL','GOOGLE_GEMINI_BASE_URL','HTTPS_PROXY','DSH_MCP_ROUTE','DSH_MCP_SESSION']) {
          if (key in process.env) return fail('unexpected env: '+key)
        }
        return reply({protocolVersion:1})
      }
      if (method === 'session/new') {
        if (scenario === 'auth') return fail('auth_required')
        if (!params.mcpServers[0]?.env.some(e => e.name === 'DSH_MCP_SESSION' && e.value === 'chat')) return fail('missing bridge')
        return reply({sessionId:'sid'})
      }
      if (method !== 'session/prompt') return reply({})
      if (scenario === 'empty') return reply({stopReason:'end_turn'})
      if (scenario === 'prompt-auth') return fail('invalid_grant')
      promptId = id
      text('agent_thought_chunk', 'thinking')
      if (scenario === 'banner-auth') {
        text('agent_message_chunk', '⚠ UNAUTHENTICATED (code 401)')
        return reply({stopReason:'end_turn'})
      }
      const toolCall = {toolCallId:'call', name:'read_file', title:'read_file', rawInput:{path:'test'}}
      update({sessionUpdate:'tool_call', ...toolCall, status:'in_progress'})
      send({id:'approval',method:'session/request_permission',params:{sessionId:'sid',toolCall,options:[{kind:'allow_once',optionId:'yes'}]}})
    })
  `)
  const pool = ctx.openPool()
  const server = { name: 'bridge', command: 'fake', args: [], env: [
    { name: 'DSH_MCP_SESSION', value: 'chat' }, { name: 'DSH_MCP_ROUTE', value: 'route' },
  ] }
  deps.runAcp = (d, i, s) => runAcpAttempt(pool, d, i, s, [server])
  const calls = () => readFileSync(join(home, 'calls'), 'utf8').trim().split('\n')
  return { ...ctx, events, settings, calls }
}

test('official ACP streams thoughts, tools, approval and text while leaving global settings intact', async t => {
  const { deps, stats, run, events, settings, home } = fakeAcp(t)
  const approvals: string[] = []
  deps.requestApproval = async req => { approvals.push(req.sessionKey); return 'allowed-once' }
  const rec = await run()
  await rec.whenSettled()
  assert.equal(rec.failureInfo, null)
  assert.equal(rec.accountHome, home)
  assert.deepEqual(approvals, ['chat'])
  assert.deepEqual(events, ['init', 'thinking', 'tool', 'tool', 'text', 'result'])
  assert.equal(rec.getResultEvent()?.response, 'done')
  assert.equal(deps.store.get('chat')?.conversationId, 'sid')
  assert.equal(readFileSync(settings, 'utf8'), '{"useG1Credits":false}')
  assert.deepEqual(stats, { acquired: 1, released: 1, cleared: 1, fallback: 0, auth: 0 })
})

for (const phase of ['auth', 'prompt-auth', 'banner-auth']) {
  test(`official ${phase} failure is terminal and leaves login to the CLI user`, async t => {
    const { stats, run, calls } = fakeAcp(t, phase)
    const rec = await run()
    await rec.whenSettled()
    assert.equal(rec.failureInfo?.code, Err.AUTH)
    assert.match(rec.failureInfo?.message ?? '', /terminal/i)
    assert.doesNotMatch(rec.failureInfo?.message ?? '', /\/agy auth/)
    assert.equal(calls().filter(c => c === 'session/new').length, 1)
    assert.equal(calls().filter(c => c === 'session/prompt').length, phase === 'auth' ? 0 : 1)
    assert.deepEqual(stats, { acquired: 1, released: 1, cleared: 1, fallback: 0, auth: 0 })
  })
}

test('official empty prompt fails once without issuing a successful result or CLI replay', async t => {
  const { stats, run, events, calls } = fakeAcp(t, 'empty')
  const rec = await run()
  await rec.whenSettled()
  assert.equal(rec.failureInfo?.code, Err.EMPTY_RESPONSE)
  assert.equal(rec.hasConsumableResult, false)
  assert.deepEqual(events, ['init'])
  assert.equal(calls().filter(c => c === 'session/prompt').length, 1)
  assert.deepEqual(stats, { acquired: 1, released: 1, cleared: 1, fallback: 0, auth: 0 })
})
