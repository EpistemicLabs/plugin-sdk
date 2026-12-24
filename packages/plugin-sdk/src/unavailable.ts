import type { ErrorCode } from './channel-protocol'

/** The channel cannot be read or written now; whether asking again can help. */
export interface ChannelUnavailable {
  kind: 'unavailable'
  reason: 'access_revoked' | 'unreachable' | 'rate_limited' | 'bad_answer'
  retryable: boolean
}

/** A failure on the wire as an account says it. */
export function unavailableOf({ code, retryable }: { code: ErrorCode; retryable: boolean }): ChannelUnavailable {
  switch (code) {
    case 'access_revoked': case 'unreachable': case 'rate_limited': case 'bad_answer':
      return { kind: 'unavailable', reason: code, retryable }
    case 'invalid_request': case 'unknown_method': case 'unknown_account':
      return { kind: 'unavailable', reason: 'bad_answer', retryable: false }
    default:
      return { kind: 'unavailable', reason: 'unreachable', retryable }
  }
}
