/** The channel cannot be read or written now; whether asking again can help. */
export interface ChannelUnavailable {
  kind: 'unavailable'
  reason: 'access_revoked' | 'unreachable' | 'rate_limited' | 'bad_answer'
  retryable: boolean
}
