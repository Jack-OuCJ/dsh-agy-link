import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sandboxEnv } from '../helpers/sandbox-env.ts'
import { brainDirCandidates, conversationsDirCandidates } from '../../src/runtime/agy/db/paths.ts'

test('an explicit system HOME confines official DB and transcript discovery to that HOME', () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-official-paths-'))
  const restore = sandboxEnv(home)
  try {
    const isolated = join(home, '.dsh', 'agy-accounts', 'other')
    mkdirSync(isolated, { recursive: true })
    const dir = join(home, '.gemini', 'antigravity-cli')
    assert.deepEqual(conversationsDirCandidates(home), [join(dir, 'conversations')])
    assert.deepEqual(brainDirCandidates(home), [join(dir, 'brain')])
    assert.ok(conversationsDirCandidates().includes(join(isolated, '.gemini', 'antigravity-cli', 'conversations')))
  } finally {
    restore()
    rmSync(home, { force: true, recursive: true })
  }
})
