import { z } from 'zod'
import { cursorSchema, providerIdSchema } from './wire-ids'

/**
 * The send receipt: what a plugin's send tool says about the message it sent, beside its
 * answer in the tool result's `_meta`, so a reply finds the task that wrote. The cockpit's relay reads it from the
 * result of the very call it made, and binds it to that call's caller and sign-in; a receipt names neither. The text of
 * an answer is never read for one. A field the contract does not have is dropped.
 *
 * It is kept in this private package until the contract is published: the MCP package a tool server uses goes to npm.
 */

/** The `_meta` key of a tool result the receipt is under. */
export const SEND_RECEIPT_META = 'pandos/send-receipt'

const MAX_LINK = 500
/** A link a person can open: https, no sign-in in it, and nothing that could start a line or a word of its own. */
const linkSchema = z.string().max(MAX_LINK).regex(/^https:\/\/[^\s\p{Cc}]+$/u).transform((text, context) => {
  const url = URL.canParse(text) ? new URL(text) : null
  if (url && url.username === '' && url.password === '' && url.href.length <= MAX_LINK) return url.href
  context.addIssue({ code: 'custom', message: 'a link without a sign-in, at most 500 characters' })
  return z.NEVER
})

const receiptSchema = z.discriminatedUnion('outcome', [
  z.object({
    version: z.literal(1),
    outcome: z.literal('sent'),
    conversationId: providerIdSchema,
    /** The thread its replies come in; the message itself when it starts one; null in a conversation without threads. */
    threadId: providerIdSchema.nullable(),
    messageId: providerIdSchema,
    /** Replies count from it. */
    cursor: cursorSchema,
    /** Where a person opens it. */
    url: linkSchema.nullable(),
  }),
  /** Nothing went out. A tool says so only when it is sure. */
  z.object({ version: z.literal(1), outcome: z.literal('not_sent') }),
])

export type SendReceipt = Extract<z.infer<typeof receiptSchema>, { outcome: 'sent' }>

/** `unknown`: the tool gave no receipt that can be read, so the message may have gone out. It is shown, never sent again. */
export type SendOutcome = { kind: 'sent'; receipt: SendReceipt } | { kind: 'not_sent' } | { kind: 'unknown' }

const resultSchema = z.looseObject({ _meta: z.looseObject({ [SEND_RECEIPT_META]: receiptSchema }) })

/** What the result of a send tool says about its message. */
export function sendOutcomeOf(result: unknown): SendOutcome {
  const parsed = resultSchema.safeParse(result)
  if (!parsed.success) return { kind: 'unknown' }
  const receipt = parsed.data._meta[SEND_RECEIPT_META]
  return receipt.outcome === 'sent' ? { kind: 'sent', receipt } : { kind: 'not_sent' }
}
