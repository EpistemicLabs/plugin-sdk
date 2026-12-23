import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { sendOutcomeOf } from '../src/send-receipt'
import { sendTool } from '../src/send-tool'
import type { SendToolAnswer } from '../src/send-tool'

// The tools of a manifest's `sendTools` (send-tool.ts): what the cockpit learns of a message from their results.

const receipt = { conversationId: 'room/7', threadId: 'n-1', messageId: 'n-1', cursor: '0001', url: null }
const shape = { room: z.string().min(1).describe('The room'), text: z.string().max(5), at: z.number().optional() }
const tool = (answer: () => Promise<SendToolAnswer>) => {
  const send = vi.fn(answer)
  return { send, ...sendTool(shape, send) }
}

describe('sendTool', () => {
  it('gives the receipt of a sent message', async () => {
    const { send, handler } = tool(async () => ({ outcome: 'sent', text: 'Posted.', receipt }))
    const result = await handler({ room: 'room/7', text: 'Hi' }, 'extra')
    expect(send).toHaveBeenCalledWith({ room: 'room/7', text: 'Hi' }, 'extra')
    expect(result).toMatchObject({ content: [{ type: 'text', text: 'Posted.' }] })
    expect(result.isError).toBeUndefined()
    expect(sendOutcomeOf(result)).toEqual({ kind: 'sent', receipt: { version: 1, outcome: 'sent', ...receipt } })
  })

  it('refuses input that does not fit as not sent, and sends nothing', async () => {
    const { send, handler } = tool(async () => ({ outcome: 'sent', text: '', receipt }))
    const result = await handler({ room: '', text: 'far too long' }, undefined)
    expect(send).not.toHaveBeenCalled()
    expect(sendOutcomeOf(result)).toEqual({ kind: 'not_sent' })
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/^Nothing was sent.*room.*text/s) }] })
  })

  it('says not sent only when the tool does; a failure is not known, and tells nothing of the error', async () => {
    expect(sendOutcomeOf(await tool(async () => ({ outcome: 'not_sent', text: 'Closed.' })).handler({ room: 'r', text: 'Hi' }, undefined))).toEqual({ kind: 'not_sent' })
    expect(sendOutcomeOf(await tool(async () => ({ outcome: 'unknown', text: 'Timed out.' })).handler({ room: 'r', text: 'Hi' }, undefined))).toEqual({ kind: 'unknown' })
    const failed = await tool(async () => { throw new Error('sent-text-in-error') }).handler({ room: 'r', text: 'Hi' }, undefined)
    expect(sendOutcomeOf(failed)).toEqual({ kind: 'unknown' })
    expect(JSON.stringify(failed)).not.toContain('sent-text-in-error')
  })

  it('shows an agent the whole input, and takes any', () => {
    const { inputSchema } = tool(async () => ({ outcome: 'not_sent', text: '' }))
    expect(z.toJSONSchema(inputSchema)).toMatchObject({
      type: 'object', required: ['room', 'text'],
      properties: { room: { type: 'string', minLength: 1, description: 'The room' }, text: { type: 'string', maxLength: 5 }, at: { type: 'number' } },
    })
    expect(inputSchema.safeParse({ room: 1, more: true })).toEqual({ success: true, data: { room: 1, more: true } })
  })
})
