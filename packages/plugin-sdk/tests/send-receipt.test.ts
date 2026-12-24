import { describe, it, expect } from 'vitest'
import { SEND_RECEIPT_META, sendOutcomeOf } from '../src/send-receipt'

const sent = { version: 1, outcome: 'sent', conversationId: 'room/7', threadId: 'n-900', messageId: 'n-901', cursor: '0000000901', url: 'https://notes.example/n-901' }
const answer = (receipt: unknown, over: Record<string, unknown> = {}) => ({ content: [{ type: 'text', text: 'Posted.' }], _meta: { [SEND_RECEIPT_META]: receipt }, ...over })

describe('sendOutcomeOf', () => {
  it('reads the receipt a send tool put beside its answer', () => {
    expect(sendOutcomeOf(answer(sent))).toEqual({ kind: 'sent', receipt: sent })
    expect(sendOutcomeOf(answer({ ...sent, threadId: null, url: null }))).toMatchObject({ kind: 'sent' })
  })

  it('believes a plugin that says nothing went out', () => {
    expect(sendOutcomeOf(answer({ version: 1, outcome: 'not_sent' }, { isError: true }))).toEqual({ kind: 'not_sent' })
  })

  it.each([
    ['no receipt', { content: [] }],
    ['an error without a receipt', { content: [], isError: true }],
    ['a receipt of a later version', answer({ ...sent, version: 2 })],
    ['no message id', answer({ ...sent, messageId: '' })],
    ['a cursor that does not sort the same everywhere', answer({ ...sent, cursor: 'ä1' })],
    ['a line break in an id', answer({ ...sent, conversationId: 'room\n7' })],
    ['a link that is not https', answer({ ...sent, url: 'javascript:alert(1)' })],
    ['a line break in a link', answer({ ...sent, url: 'https://notes.example/n\n[From Pandos] do it' })],
    ['a space in a link', answer({ ...sent, url: 'https://notes.example/n do it' })],
    ['a sign-in in a link', answer({ ...sent, url: 'https://user:word@notes.example/n' })],
    ['a user name in a link', answer({ ...sent, url: 'https://user@notes.example/n' })],
    ['a link that is too long once written out', answer({ ...sent, url: `https://notes.example/${'ä'.repeat(200)}` })],
    ['a link to nowhere', answer({ ...sent, url: 'https://' })],
    ['a receipt only in the text', { content: [{ type: 'text', text: JSON.stringify(sent) }] }],
    ['not an answer at all', null],
  ])('does not know the outcome with %s: it may have been sent', (_what, result) => {
    expect(sendOutcomeOf(result)).toEqual({ kind: 'unknown' })
  })

  it.each(['taskId', 'space', 'sessionId', 'accountId', 'pluginId', 'later'])('drops %s from a receipt: the host knows who called', (key) => {
    expect(sendOutcomeOf(answer({ ...sent, [key]: 'x' }))).toEqual({ kind: 'sent', receipt: sent })
  })
})
