import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultConfig, Err, type PluginConfig } from '../../src/common/types.ts'
import { selectSessionAccount } from '../../src/provider/account-selection.ts'
import { listAvailableModels, resolveModelInfo, type ModelResolutionDeps } from '../../src/provider/model-resolution.ts'
import { countRoutingSlots, providerRetryPolicyFor, streamWithEffortRetry } from '../../src/provider/retry-policy.ts'
import type { AgyGenerateOptions } from '../../src/common/protocol.ts'
import { resolvePromptBinding, type ResolveBindingInput } from '../../src/provider/prompt-binding.ts'

const cfg: PluginConfig = {
  ...defaultConfig(), runtimeMode: 'official_native', authMode: 'gemini_api_key',
  defaultModel: 'claude-sonnet-5-5',
}
const forbidden = new Proxy({}, { get: (_, key) => assert.fail(`managed access: ${String(key)}`) }) as never

test('official route keeps the requested model without consulting pools, credentials or billing tiers', async () => {
  const selected = await selectSessionAccount({
    deps: { pool: forbidden, geminiKeys: forbidden, store: forbidden },
    cfg, model: '', sessionKey: 'session', isAux: false,
  })
  assert.equal(selected.account, undefined)
  assert.equal(selected.routeTier, undefined)
  assert.equal(selected.family, 'anthropic')
  assert.equal(selected.activeModel, 'claude-sonnet-5-5')
})

test('official picker and resolution use only the unscoped CLI catalog, retaining visibility and effort', () => {
  const deps: ModelResolutionDeps = {
    getConfig: () => ({ ...cfg, hiddenModels: ['hidden'] }),
    pool: forbidden, geminiKeys: forbidden,
    catalog: {
      get(id?: string) {
        assert.equal(id, undefined)
        return { models: [
          { id: 'claude-sonnet-5-5', name: 'Sonnet', efforts: ['high'] },
          { id: 'hidden', name: 'Hidden', efforts: [] },
        ] }
      },
    } as unknown as ModelResolutionDeps['catalog'],
    warnOnce: () => {}, isEffortUnsupported: () => false,
  }
  assert.deepEqual(listAvailableModels(deps).map(m => m.id), ['claude-sonnet-5-5'])
  const info = resolveModelInfo(deps, cfg.defaultModel)
  assert.equal(info.name, 'Sonnet')
  assert.equal(info.reasoning?.efforts?.[0]?.id, 'high')
  assert.equal(resolveModelInfo(deps, 'hidden').name, 'Hidden')
})

test('official transport has no routing slots and never replays refusals against another account', async () => {
  assert.equal(countRoutingSlots(forbidden, forbidden, cfg), 0)
  const policy = providerRetryPolicyFor(forbidden, forbidden, cfg)
  for (const code of [Err.AUTH, Err.QUOTA, Err.RATE_LIMIT, Err.ELIGIBILITY]) {
    assert.ok(!policy.retryableCodes.includes(code))
  }
  let attempts = 0
  const stream = streamWithEffortRetry({
    getConfig: () => cfg, pool: forbidden, geminiKeys: forbidden,
    learnEffortUnsupported: () => assert.fail('unexpected learning'),
    async *streamAttempt() {
      attempts++
      yield { type: 'finish', reason: { kind: 'error', failure: { code: Err.QUOTA, message: 'quota' } } } as const
    },
  }, { purpose: 'compaction', model: 'test' } as AgyGenerateOptions)
  const results = []
  for await (const chunk of stream) results.push(chunk)
  assert.equal(results.length, 1)
  assert.equal(attempts, 1)
})

test('official resume accepts an exact session only, never a legacy account or key suffix', () => {
  const old = { conversationId: 'old', lastMessageCount: 1, updatedAt: 23 }
  const bindings = new Map([['chat:acc_primary', old], ['chat:gemini_key:k', old]])
  const input: ResolveBindingInput = {
    cfg, ctx: { sessionKey: 'chat', isAux: false } as ResolveBindingInput['ctx'],
    account: undefined, activeModel: 'a', currentModel: 'a', persistBinding: true,
    bindingKey: 'chat', sessionAccountKey: 'chat', messages: [], lastAssistantIdx: -1,
    deps: {
      store: {
        get: (key: string) => bindings.get(key), all: () => Object.fromEntries(bindings),
        delete: (key: string) => bindings.delete(key),
      } as unknown as ResolveBindingInput['deps']['store'],
      getActiveRun: () => undefined, recentlyCompactedSessions: new Map(), deliverContext: async () => '',
    },
  }
  assert.equal(resolvePromptBinding(input).binding, undefined)
  bindings.set('chat', { ...old, conversationId: 'current' })
  assert.equal(resolvePromptBinding(input).binding?.conversationId, 'current')
  assert.equal(bindings.size, 3)
})
