// Local Gemini App permission prompts belong to the user, not the handoff watcher.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { GeminiAppAccount } from '../../src/common/gemini-app-types.ts'
import { buildHandoffJobSpec } from '../../src/domain/gemini-app/handoff-contract.ts'
import { observeTaskEvents } from '../../src/provider/gemini-app/handoff-stream.ts'
import { MacOsGeminiDriver } from '../../src/runtime/gemini-app/driver-macos.ts'
import { WindowsGeminiDriver } from '../../src/runtime/gemini-app/driver-windows.ts'

const runCommand = async (): Promise<never> => assert.fail('unexpected desktop command')
const macDriver = () => new MacOsGeminiDriver({ runCommand })

const account: GeminiAppAccount = {
  id: 'acc_1', alias: 'Main', driverKind: 'local-macos', enabled: true, createdAt: 1,
  totalTasks: 0, successfulTasks: 0, failedTasks: 0,
}

test('local drivers have no permission-clicking or unscoped desktop cancellation hooks', () => {
  for (const driver of [macDriver(), new WindowsGeminiDriver({ runCommand, exePath: 'test.exe' })]) {
    assert.equal('approvePendingPrompt' in driver, false)
    assert.equal('cancelTask' in driver, false)
  }
})

test('local handoff leaves permission cards to the user even with a legacy driver', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-permission-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const spec = buildHandoffJobSpec(dir, 'manual-1')
  mkdirSync(spec.handoffDir)
  let approvals = 0
  const driver = Object.assign(macDriver(), {
    approvePendingPrompt: async () => { approvals++; return 'Allow' },
  })
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), 5000)
  t.after(() => clearTimeout(deadline))
  const events = observeTaskEvents(spec, driver, account, controller.signal, 1200)
  await assert.rejects(async () => {
    for await (const event of events) assert.fail(`unexpected ${event.kind}`)
  }, /timed out after 1200ms of inactivity/)
  assert.equal(approvals, 0)
})

test('manual confirmation progress can be followed by a completed result', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-manual-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const spec = buildHandoffJobSpec(dir, 'manual-2')
  mkdirSync(spec.handoffDir)
  writeFileSync(spec.progressFile, '{"ts":1,"phase":"awaiting_takeover"}\n{"ts":2,"phase":"completed"}\n')
  writeFileSync(spec.resultFile, 'TASK_MODE_OK')
  const events = []
  for await (const event of observeTaskEvents(spec, macDriver(), account, undefined, 5000)) events.push(event)
  assert.equal(events[0]?.progress?.phase, 'awaiting_takeover')
  assert.equal(events.at(-1)?.resultMarkdown, 'TASK_MODE_OK')
})
