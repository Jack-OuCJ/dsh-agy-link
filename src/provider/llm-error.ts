import { LlmError, type LlmFailure } from '@deepseek-ai/dsh-llm'
import type { Err } from '../common/types.ts'

// Newer hosts reserve the constructor for built-in codes. Older SDKs only
// expose the constructor. Both paths must keep the host's error identity and
// the provider code used by the retry policy.
type ProviderCode = (typeof Err)[keyof typeof Err]
type ErrorApi = { fromFailure(failure: LlmFailure): LlmError } | (new (message: string, code: string) => LlmError)

function bindProviderError(api: ErrorApi): (message: string, code: ProviderCode) => LlmError {
  if ('fromFailure' in api) return (message, code) => api.fromFailure({ message, code })
  return (message, code) => new api(message, code)
}

export const agyLlmError = bindProviderError(LlmError)
