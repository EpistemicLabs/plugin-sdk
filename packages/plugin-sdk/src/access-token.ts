import { z } from 'zod'

/**
 * An access token of an OAuth sign-in, as Pandos has it now. The plugin asks before each request to the provider and keeps
 * none: Pandos keeps it for as long as it holds. One the provider refused is named with the next question, so Pandos gets
 * another.
 */
export interface AccessToken {
  kind: 'token'
  token: string
  /** Epoch ms. */
  expiresAt: number
}

/** One header can carry it. */
export const tokenTextSchema = z.string().max(16_384).regex(/^[\x21-\x7e]+$/)
export const accessTokenSchema = z.object({ token: tokenTextSchema, expiresAt: z.number() })
