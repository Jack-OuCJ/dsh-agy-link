import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { sandboxEnv } from '../helpers/sandbox-env.ts'
import { resolveConfig, overridesPath } from '../../src/common/config.ts'
import { runImageCli } from '../../src/cli/image.ts'
import { apply } from '../../src/index.ts'
import { createCoreHostHelpers } from '../../src/host/services.ts'

function isolate(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agy-no-secrets-'))
  const saved = { ...process.env }
  sandboxEnv(root)
  for (const key of Object.keys(process.env)) if (key.startsWith('DSH_AGY_')) delete process.env[key]
  process.env.PATH = ''
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
    rmSync(root, { recursive: true, force: true })
  })
  return root
}

test('native runtime is opt-in, invalid explicit mode fails closed', () => {
  assert.equal(resolveConfig({}, {}, {}).runtimeMode, 'managed')
  assert.throws(() => resolveConfig({}, { DSH_AGY_RUNTIME_MODE: 'typo' }, {}), /runtimeMode/)
  const cfg = resolveConfig({ runtimeMode: 'managed', extraArgs: ['--settings'], addDirs: ['/old'], agent: 'prior', suppressAgyAutoUpdate: true }, {
    DSH_AGY_RUNTIME_MODE: 'official_native', DSH_AGY_TRANSPORT: 'cli', DSH_AGY_AUTH_MODE: 'gemini_api_key',
  }, { runtimeMode: 'managed', useG1Credits: true, autoWarmup: true, cloudCodeUrl: 'https://invalid.test' })
  assert.equal(cfg.runtimeMode, 'official_native')
  assert.equal(cfg.transport, 'acp')
  assert.equal(cfg.mcpConfigScope, 'acp')
  assert.deepEqual(cfg.extraArgs, [])
  assert.deepEqual(cfg.addDirs, [])
  assert.equal(cfg.agent, '')
  assert.equal(cfg.suppressAgyAutoUpdate, false)
  assert.equal(cfg.cloudCodeUrl, '')
  assert.equal(cfg.useG1Credits || cfg.autoWarmup || cfg.imageTool || cfg.cloakSystemPrompt, false)
})

test('a blocked state directory prevents activation before any managed service can start', t => {
  const root = isolate(t)
  writeFileSync(join(root, 'agy-link'), 'blocker')
  assert.throws(() => apply({} as Context), /runtime-overrides/)
  assert.equal(existsSync(join(root, 'agy-accounts')), false)
})

test('unreadable or malformed mode configuration cannot start managed services or be overwritten', t => {
  const root = isolate(t)
  mkdirSync(join(root, 'agy-link'))
  const ctx = {} as Context
  const core = createCoreHostHelpers(ctx, {}, () => {}, 'official_native')
  for (const text of ['{', 'null', '[]', '{"runtimeMode":null}', '{"runtimeMode":""}', '{"runtimeMode":"native"}']) {
    writeFileSync(overridesPath(), text)
    assert.throws(() => apply(ctx), /runtimeMode|runtime-overrides/)
    assert.throws(() => core.setOverride('enabled', false), /runtimeMode|runtime-overrides/)
    assert.equal(readFileSync(overridesPath(), 'utf8'), text)
    assert.equal(existsSync(join(root, 'agy-accounts')), false)
  }
})

test('native activation does not create pool state, mount lease or expose managed commands', async t => {
  const root = isolate(t)
  const commands = new Map<string, { handler: (q: {rawInput:string}) => unknown }>()
  const routes = new Set<string>()
  const clean: Array<() => unknown> = []
  let adapter: unknown
  const webServer = { port: 3333, register(route: {path:string}) { routes.add(route.path) } }
  const ctx = {
    get: (name: string) => name === 'webServer' ? webServer : undefined,
    llm: { registerAdapter: (_: unknown, value: unknown) => { adapter = value } },
    commands: { register: (c: { name:string; handler: (q:{rawInput:string}) => unknown }) => commands.set(c.name, c) },
    on: () => () => {}, effect(fn: () => unknown) { const f = fn(); if (typeof f === 'function') clean.push(f as () => unknown) },
    inject(names: string[], fn: (ctx: unknown) => unknown) { if (names.includes('webServer')) this.effect(() => fn(this)) },
  }
  t.after(async () => { for (const f of clean.reverse()) await f() })
  mkdirSync(join(root, 'agy-link'))
  const old = join(root, 'agy-link', 'sessions.json')
  writeFileSync(old, 'old managed state')
  writeFileSync(overridesPath(), JSON.stringify({ runtimeMode: 'official_native', bootProbeEnabled: false, mcpBridge: false }))
  apply(ctx as unknown as Context)
  assert.ok(adapter)
  assert.ok([...routes].some(path => path.endsWith('/status')))
  assert.ok(![...routes].some(path => /lease|auth|pool|quota|gemini-key/.test(path)))
  assert.equal(existsSync(join(root, 'agy-accounts')), false)
  assert.equal(readFileSync(old, 'utf8'), 'old managed state')
  assert.deepEqual([...commands.keys()], ['agy'])
  const result = await commands.get('agy')!.handler({rawInput: 'import fake-secret'})
  assert.doesNotMatch(JSON.stringify(result), /fake-secret/)
})

test('standalone image CLI refuses native mode before constructing a pool', async t => {
  isolate(t)
  process.env.DSH_AGY_RUNTIME_MODE = 'official_native'
  let error = ''
  const code = await runImageCli(['--prompt', 'test'], { createService: () => assert.fail('pool service'), stderr: s => { error += s } })
  assert.notEqual(code, 0)
  assert.match(error, /official_native/)
})
