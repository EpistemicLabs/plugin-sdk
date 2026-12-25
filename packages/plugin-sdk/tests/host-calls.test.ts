import { describe, expect, it } from 'vitest'
import { noToken, unavailableFrom } from '../src/host-calls'

// Why there is no access token, as the answer of Pandos's route and back.

describe('the answer when there is no access token', () => {
  it('has a server error only for what may pass by itself, and says the reason back', () => {
    const statuses = ([['access_revoked', false], ['unreachable', true], ['rate_limited', true], ['bad_answer', false]] as const).map(([reason, retryable]) => {
      const { status, ...error } = noToken({ reason, retryable })
      expect(unavailableFrom({ error })).toEqual({ kind: 'unavailable', reason, retryable })
      return [reason, status]
    })
    expect(statuses).toEqual([['access_revoked', 409], ['unreachable', 503], ['rate_limited', 429], ['bad_answer', 424]])
  })
})
