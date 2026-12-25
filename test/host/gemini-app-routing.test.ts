import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultConfig } from '../../src/common/types.ts'
import { streamUnifiedWithGeminiApp } from '../../src/host/adapter-stream.ts'

test('an active Gemini App cannot take over a key-only request, even on a key error', async () => {
  for (const fail of [false, true]) {
    const calls: string[] = []
    const stream = streamUnifiedWithGeminiApp({
      deps: { getConfig: () => ({ ...defaultConfig(), authMode: 'gemini_api_key' }) } as never,
      effective: { model: 'gemini-4-hydrogen', purpose: 'chat', messages: [] } as never,
      geminiApp: {
        canServe: () => true,
        stream: async function* () { calls.push('app'); yield { type: 'finish', reason: { kind: 'stop' } } },
      },
      runAgyStream: async function* () {
        calls.push('agy')
        if (fail) throw new Error('no configured key')
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    const consume = async () => {
      const chunks = []
      for await (const chunk of stream) chunks.push(chunk)
      return chunks
    }
    if (fail) await assert.rejects(consume(), /no configured key/)
    else assert.equal((await consume()).length, 1)
    assert.deepEqual(calls, ['agy'])
  }
})
