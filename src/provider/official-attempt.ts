import { LlmError } from '@deepseek-ai/dsh-llm'
import { agyLlmError } from './llm-error.ts'
import { Err } from '../common/types.ts'
import type { AttemptDeps, AttemptInput } from './attempt.ts'
import { createAttemptSlot, type AttemptSlot } from './attempt-slot.ts'

/** Reject rather than silently dropping a requested guarantee or running `agy -p`. */
export function officialAttemptConflict(input: AttemptInput): string | undefined {
  if (input.account || input.routeTier) return 'official_native cannot use managed accounts or API keys'
  if ((input.transport ?? input.cfg.transport) !== 'acp') return 'official_native requires agy acp; CLI print mode is disabled'
  if (input.agent?.trim() || input.cfg.agent?.trim()) return 'official_native does not support agyAgent'
  if (input.jsonSchema?.trim()) return 'official_native does not support agyJsonSchema'
  if (input.agySettings?.trim() || input.cfg.agySettings?.trim()) return 'official_native does not support agySettings'
  if (input.cfg.extraArgs?.length) return 'official_native does not support extraArgs'
  return undefined
}

/** The ACP driver owns the semaphore after handoff. No credential lease,
 * token preflight, settings merge, fallback prompt or CLI recording here. */
export async function runOfficialAttempt(deps: AttemptDeps, input: AttemptInput) {
  let slot: AttemptSlot | undefined
  try {
    const conflict = officialAttemptConflict(input)
    if (conflict) throw agyLlmError(conflict, Err.AGY_ERROR)
    if (!deps.runAcp) throw agyLlmError('official_native requires an ACP driver', Err.AGY_ERROR)
    slot = createAttemptSlot(await deps.acquire(input.signal), undefined, deps.log)
    if (input.signal?.aborted) throw new LlmError('ACP request aborted before dispatch', 'ABORTED')
    const rec = await deps.runAcp(deps, input, slot)
    if (!rec) throw agyLlmError('ACP unavailable; official_native will not retry in CLI print mode', Err.AGY_ERROR)
    return rec
  } catch (err) {
    slot?.releaseOnce()
    deps.clearInFlightPrompt(input.sessionKey, input.prompt)
    throw err
  }
}
