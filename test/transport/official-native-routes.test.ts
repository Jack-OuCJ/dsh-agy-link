import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { NativeHostServices } from '../../src/host/native-services.ts'
import * as router from '../../src/transport/http/router.ts'
import { register as managedConfig } from '../../src/transport/http/routes/config.ts'
import { register as managedStatus } from '../../src/transport/http/routes/status.ts'
import { collectWorkspaceRoots } from '../../src/transport/http/routes/media.ts'
import { sandboxEnv } from '../helpers/sandbox-env.ts'
import { fakeReq, fakeServices, fakeWebServer, invoke, routeFor, spy } from './http-contract-helpers.ts'

const prefix = '/plugins/agy-link/'
function native(overrides = {}) {
  const web = fakeWebServer()
  const writes = spy(undefined)
  const services = fakeServices({
    setOverride: writes,
    getPendingRuntimeMode: () => 'managed',
    sessionsSvc: () => ({ get: (id: string) => id === 'abc' ? {
      log: [{ type: 'model/selection', data: { provider: 'antigravity', model: 'chosen' } }],
    } : undefined }),
    ...overrides,
  }, { runtimeMode: 'official_native', agySettings: 'PRIVATE', geminiBaseUrl: 'PRIVATE' })
  for (const key of ['pool', 'geminiKeys', 'quota', 'auth', 'poolAuth', 'warmup', 'translation', 'ecosystem']) {
    Object.defineProperty(services, key, { get: () => assert.fail(`unexpected managed access: ${key}`) })
  }
  const dispose = router.registerNativeRoutes(web, services as unknown as NativeHostServices)
  return { web, writes, dispose, route: (name: string) => routeFor(web.routes, prefix + name) }
}

test('official native registers and disposes only its exact allowlist and static assets', () => {
  const { web, dispose } = native()
  assert.deepEqual(web.routes.map(r => `${r.kind} ${r.path}`).sort(), [
    ...['config', 'embed', 'media', 'mermaid.min.js', 'session-view', 'status'].map(name => `exact ${prefix}${name}`),
    `prefix ${prefix}assets`,
  ])
  dispose()
  assert.deepEqual(web.disposed, web.routes.map(r => r.path))
})

test('native previews include official artifacts but never discover account-pool homes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-native-media-'))
  const restore = sandboxEnv(dir)
  t.after(() => { restore(); rmSync(dir, { recursive: true, force: true }) })
  const official = join(dir, '.gemini', 'antigravity-cli', 'brain')
  const managed = join(dir, '.dsh', 'agy-accounts', 'stub', '.gemini', 'antigravity-cli', 'brain')
  for (const path of [official, managed]) mkdirSync(path, { recursive: true })
  const roots = collectWorkspaceRoots(fakeServices({}, { runtimeMode: 'official_native' }))
  assert.ok(roots.includes(official))
  assert.ok(!roots.includes(managed))
})

test('native dynamic routes still enforce host auth before reads and writes', async () => {
  const { route, writes } = native({ connection: () => ({ requestRejection: () => 401 }) })
  for (const path of ['config', 'session-view', 'status']) {
    const result = await invoke(route(path), { headers: {}, method: 'POST' })
    assert.equal(result.status(), 401)
  }
  assert.deepEqual(writes.calls, [])
})

test('native views omit managed data, retain ETags and reflect the DSH selection', async () => {
  const { route } = native({ runtimeModeLocked: false })
  const status = await invoke(route('status'), fakeReq('GET'))
  assert.equal(status.status(), 200)
  const body = status.json() as Record<string, unknown>
  assert.equal(body.runtimeMode, 'official_native')
  assert.equal(body.pendingRuntimeMode, 'managed')
  assert.equal(body.runtimeModeLocked, false)
  assert.equal(body.transport, 'acp')
  assert.equal(body.builtInMediaPreviewOnly, true)
  assert.doesNotMatch(status.text(), /PRIVATE|geminiApiKey|geminiKeyPool|"auth"|"pool"|credentialOrder/)
  assert.equal((await invoke(route('status'), { headers: { 'if-none-match': status.headers().ETag } })).status(), 304)
  const session = await invoke(route('session-view'), fakeReq('GET', '/?session=abc'))
  assert.equal(session.status(), 200)
  const view = session.json() as Record<string, unknown>
  assert.equal(view.model, 'chosen')
  assert.equal(view.accountId, null)
  assert.equal(view.percent, null)
})

test('native config validates only authorized settings and cannot write managed knobs', async () => {
  const notifyPicker = spy(undefined)
  const { route, writes } = native({ notifyPicker })
  const config = route('config')
  assert.equal((await invoke(config, fakeReq('GET'))).status(), 405)
  for (const [key, value] of [
    ['runtimeMode', 'native'], ['runtimeMode', true], ['geminiBaseUrl', ''], ['authMode', 'google_pool'],
    ['autoWarmup', true], ['credentialOrder', []], ['cloudCodeUrl', ''], ['agySettings', '{}'],
    ['transport', 'cli'], ['builtInMediaPreviewOnly', false], ['forwardSystemPrompt', 'true'],
    ['permissionMode', 'bad'], ['hiddenModels', [3]], ['__proto__', []],
  ]) {
    assert.equal((await invoke(config, fakeReq('POST', '/', { key, value }))).status(), 400, String(key))
  }
  assert.deepEqual(writes.calls, [])
  for (const [key, value] of [['runtimeMode', 'managed'], ['forwardSystemPrompt', true], ['selectedModels', ['chosen']]]) {
    assert.equal((await invoke(config, fakeReq('POST', '/', { key, value }))).status(), 200)
    assert.deepEqual(writes.calls.at(-1), [key, value])
  }
  assert.equal(notifyPicker.calls.length, 1, 'only live catalog changes invalidate the picker')
})

test('managed status reports pinned and pending modes; both routes respect the environment lock', async () => {
  const web = fakeWebServer()
  const writes = spy(undefined)
  const services = fakeServices({
    setOverride: writes,
    getPendingRuntimeMode: () => 'official_native',
    geminiKeys: { hasEnabledKey: () => true, getPublicView: () => ({ keys: [{ id: 'stub', masked: 'stub' }] }) },
  }, { runtimeMode: 'managed' })
  managedConfig(web.register, services)
  managedStatus(web.register, services)
  const status = await invoke(routeFor(web.routes, prefix + 'status'), fakeReq('GET'))
  const body = status.json() as Record<string, unknown>
  assert.equal(body.runtimeMode, 'managed')
  assert.equal(body.pendingRuntimeMode, 'official_native')
  const config = routeFor(web.routes, prefix + 'config')
  const post = (value: unknown) => fakeReq('POST', '/', { key: 'runtimeMode', value })
  assert.equal((await invoke(config, post('invalid'))).status(), 400)
  assert.equal((await invoke(config, post('official_native'))).status(), 200)
  Object.assign(services, { runtimeModeLocked: true })
  assert.equal((await invoke(config, post('official_native'))).status(), 409)
  assert.deepEqual(writes.calls, [['runtimeMode', 'official_native']])
  const locked = native({ runtimeModeLocked: true })
  assert.equal((await invoke(locked.route('config'), post('managed'))).status(), 409)
  assert.deepEqual(locked.writes.calls, [])
})
