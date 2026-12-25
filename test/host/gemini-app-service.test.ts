import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, type TestContext } from 'node:test'
import { GeminiAppHostService } from '../../src/host/gemini-app-service.ts'

function fixture(t: TestContext) {
  const baseDir = mkdtempSync(join(tmpdir(), 'gemini-app-service-'))
  const open = () => new GeminiAppHostService({ baseDir, resolveWorkdir: () => baseDir, platform: 'linux' })
  const service = open()
  t.after(async () => {
    await service.dispose()
    rmSync(baseDir, { recursive: true, force: true })
  })
  return { baseDir, service, open }
}

it('keeps the last committed pool while both files are unavailable and on the next save', async (t) => {
  const { baseDir, service, open } = fixture(t)
  const acc = service.addAccount({ alias: 'keep', driverKind: 'local-macos' })
  const paths = ['pool.json', 'pool.json.bak'].map(name => join(baseDir, name))
  for (const file of paths) {
    renameSync(file, file + '.saved')
    mkdirSync(file)
  }
  assert.throws(() => service.removeAccount(acc.id))
  assert.ok(service.pool.getAccount(acc.id))
  for (const file of paths) {
    renameSync(file, file + '.blocked')
    renameSync(file + '.saved', file)
  }
  service.updateConfig({ enabled: true })
  const restarted = open()
  assert.ok(restarted.pool.getAccount(acc.id))
  await restarted.dispose()
})

it('a failed pool write leaves account membership, profile and route as on restart', async (t) => {
  const { baseDir, service, open } = fixture(t)
  service.updateConfig({ enabled: true })
  const acc = service.addAccount({ alias: 'keep', driverKind: 'local-windows', isolatedProfile: true })
  const poolFile = join(baseDir, 'pool.json')
  renameSync(poolFile, join(baseDir, 'pool.saved'))
  mkdirSync(poolFile)
  assert.throws(() => service.removeAccount(acc.id))
  assert.ok(service.pool.getAccount(acc.id))
  assert.ok(existsSync(acc.profileDir!))
  assert.throws(() => service.setActiveAccount(acc.id))
  assert.equal(service.getConfig().active, false)
  const restarted = open()
  assert.deepEqual(restarted.pool.snapshot(), service.pool.snapshot())
  assert.equal(restarted.getConfig().active, false)
  await restarted.dispose()
})

it('removing an account preserves manual, shared and populated profiles', (t) => {
  const { baseDir, service } = fixture(t)
  const driverKind = 'local-windows'
  const profileDir = join(baseDir, 'profiles', 'manual')
  mkdirSync(profileDir, { recursive: true })
  const manual = service.addAccount({ alias: 'manual', driverKind, profileDir })
  service.removeAccount(manual.id)
  assert.ok(existsSync(profileDir))
  const owner = service.addAccount({ alias: 'owner', driverKind, isolatedProfile: true })
  const other = service.addAccount({ alias: 'shared', driverKind, profileDir: owner.profileDir })
  service.removeAccount(owner.id)
  assert.ok(existsSync(owner.profileDir!))
  service.removeAccount(other.id)
  assert.ok(existsSync(owner.profileDir!))
  const used = service.addAccount({ alias: 'used', driverKind, isolatedProfile: true })
  const settings = join(used.profileDir!, 'preferences')
  writeFileSync(settings, 'original')
  service.removeAccount(used.id)
  assert.ok(existsSync(settings))
})
