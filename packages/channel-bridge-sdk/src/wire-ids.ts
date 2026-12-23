import { z } from 'zod'

/** How a provider's ids are written in the channel protocol and in a send receipt. */

/** An id as the provider gives it, opaque to the cockpit. */
export const providerIdSchema = z.string().regex(/^[^\p{Cc}]{1,200}$/u)

export const MAX_CURSOR = 200
/**
 * Where a message is in the order of its conversation. Of two messages the later one has the greater cursor, compared
 * character by character, and no two share one. ASCII, so every store sorts it alike.
 */
export const cursorSchema = z.string().regex(/^[\x21-\x7e]{1,200}$/)
