import { z } from 'zod'
import { SEND_RECEIPT_META } from './send-receipt'
import type { SendReceipt } from './send-receipt'

/**
 * What a send tool did. `text` is what the agent reads. `not_sent` only when nothing can have gone out; `unknown` when
 * the provider failed after it got the message.
 */
export type SendToolAnswer =
  | { outcome: 'sent'; text: string; receipt: Omit<SendReceipt, 'version' | 'outcome'> }
  | { outcome: 'not_sent' | 'unknown'; text: string }

/** A tool result as the MCP library takes it. */
export interface SendToolResult {
  [key: string]: unknown
  content: { type: 'text'; text: string }[]
  isError?: boolean
  _meta?: Record<string, unknown>
}

/** An error's own text may hold the message or what the provider sent back, so it is not passed on. */
const FAILED = 'The tool failed while it sent.'

/**
 * A tool of a manifest's `sendTools`: its input for the MCP library's `registerTool`, and its handler. Input that does
 * not fit is refused here, as not sent; the library's own check would leave open whether the message went out. An
 * agent is shown the same input rules either way.
 *
 *   const post = sendTool({ room: z.string(), text: z.string() }, async ({ room, text }) => …)
 *   server.registerTool('post_note', { description: '…', inputSchema: post.inputSchema }, post.handler)
 */
export function sendTool<Shape extends z.ZodRawShape, Extra = unknown>(
  shape: Shape,
  send: (input: z.output<z.ZodObject<Shape>>, extra: Extra) => Promise<SendToolAnswer>,
): { inputSchema: z.ZodType<Record<string, unknown>>; handler: (input: Record<string, unknown>, extra: Extra) => Promise<SendToolResult> } {
  const schema = z.object(shape)
  const { $schema: _dialect, ...shown } = z.toJSONSchema(schema, { io: 'input' })
  return {
    inputSchema: z.looseObject({}).meta(shown),
    handler: async (input, extra) => {
      const read = schema.safeParse(input)
      if (!read.success) return resultOf({ outcome: 'not_sent', text: `Nothing was sent. ${z.prettifyError(read.error)}` })
      return resultOf(await send(read.data, extra).catch((): SendToolAnswer => ({ outcome: 'unknown', text: FAILED })))
    },
  }
}

function resultOf(answer: SendToolAnswer): SendToolResult {
  const content = [{ type: 'text' as const, text: answer.text }]
  if (answer.outcome === 'unknown') return { content, isError: true }
  const receipt = { version: 1, ...(answer.outcome === 'sent' ? answer.receipt : {}), outcome: answer.outcome }
  return { content, ...(answer.outcome === 'sent' ? {} : { isError: true }), _meta: { [SEND_RECEIPT_META]: receipt } }
}
