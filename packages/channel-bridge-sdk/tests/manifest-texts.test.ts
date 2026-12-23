import { describe, expect, it } from 'vitest'
import { chatToolsSchema, manifestTextProblems, phoneTextsSchema, TEXT_LIMITS } from '../src/manifest-texts'

const SDK = { sdk: { min: '1.2.0', below: '2.0.0' } }
const WHOLE = {
  engines: SDK, grants: ['task-replies', 'inbox', 'chats'],
  auth: { method: 'device-link', phone: { devices: 'Notes › Settings › Devices', scan: 'Notes › Settings › Devices › Add', enterCode: 'Notes › Settings › Devices › Enter a code', notice: 'Öffne die App alle 14 Tage. 本当に。' } },
  parts: { mcp: {}, channel: { entry: 'channel.cjs', description: 'A note in a room a task holds wakes that task', chatTools: { read: 'read_room', link: 'link_room', send: 'post-note' } } },
}
const withText = (text: unknown) => ({ engines: SDK, parts: { channel: { description: text } } })

describe('the texts of a plugin.json', () => {
  it('may say all of it, some of it, or nothing', () => {
    expect(manifestTextProblems(WHOLE)).toEqual([])
    expect(manifestTextProblems({ engines: SDK, grants: ['chats'], auth: { method: 'device-link', phone: { scan: 'Notes › Add' } }, parts: { mcp: {}, channel: { chatTools: { read: 'read_room' } } } })).toEqual([])
    expect(manifestTextProblems({ auth: { method: 'token' }, parts: { mcp: {} } })).toEqual([])
    expect(phoneTextsSchema.parse({})).toEqual({})
  })

  it.each([
    ['nothing', ''], ['only a space', ' '], ['a space before it', ' Hello'], ['a line break', 'One\nTwo'], ['a tab', 'One\tTwo'], ['a line separator', 'One\u2028Two'],
    ['a change of direction', 'safe\u202Etxt.exe'], ['a character of no width', 'pass\u200Bword'], ['an escape sequence', '\u001b[31mred'], ['half a character', 'a\ud800b'],
    ['a number', 7], ['a list', ['Hello']], ['one more character than allowed', 'x'.repeat(TEXT_LIMITS.description + 1)],
  ])('refuses %s', (_what, text) => {
    expect(manifestTextProblems(withText(text))).toEqual([expect.stringMatching(/^parts\.channel\.description: /)])
  })

  it('counts up to the limit of each', () => {
    expect(manifestTextProblems(withText('x'.repeat(TEXT_LIMITS.description)))).toEqual([])
    const phone = (texts: object) => manifestTextProblems({ engines: SDK, auth: { method: 'device-link', phone: texts }, parts: {} })
    for (const place of ['devices', 'scan', 'enterCode']) {
      expect(phone({ [place]: 'x'.repeat(TEXT_LIMITS.place) })).toEqual([])
      expect(phone({ [place]: 'x'.repeat(TEXT_LIMITS.place + 1) })).toHaveLength(1)
    }
    expect(phone({ notice: 'x'.repeat(TEXT_LIMITS.notice) })).toEqual([])
    expect(phone({ notice: 'x'.repeat(TEXT_LIMITS.notice + 1) })).toHaveLength(1)
  })

  it.each(['read room', 'Bash(rm)', 'mcp__other:tool', 'lesen_für', 'a\nb', '', 'x'.repeat(65)])('takes no tool called %j', (name) => {
    expect(chatToolsSchema.safeParse({ read: name }).success).toBe(false)
  })

  it.each<[string, object, string]>([
    ['a phone of a token sign-in', { auth: { method: 'token', phone: { scan: 'Devices' } } }, 'auth.phone: '],
    ['a phone without a method', { auth: { phone: { scan: 'Devices' } } }, 'auth.phone: '],
    ['chat tools without the chats grant', { grants: ['task-replies'] }, 'parts.channel.chatTools: '],
    ['chat tools without any grant', { grants: undefined }, 'parts.channel.chatTools: '],
    ['chat tools without a tool server', { parts: { channel: { chatTools: { send: 'post_note' } } } }, 'parts.channel.chatTools: '],
  ])('refuses %s, where Pandos has no use for it', (_what, over, problem) => {
    expect(manifestTextProblems({ ...WHOLE, ...over })).toEqual([expect.stringContaining(problem)])
  })

  it('asks for an SDK that knows them, and only of a plugin that has one', () => {
    const from = (min: string | undefined, rest: object) => manifestTextProblems({ ...rest, engines: min === undefined ? {} : { sdk: { min, below: '9.0.0' } } })
    const each = [{ auth: { method: 'device-link', phone: { scan: 'Devices' } }, parts: {} }, { parts: { channel: { description: 'Wakes' } } }, { grants: ['chats'], parts: { mcp: {}, channel: { chatTools: { read: 'read_room' } } } }]
    for (const rest of each) {
      for (const min of [undefined, '1.0.0', '1.1.9', '1.2.0-beta.1', '0.9.0']) expect(from(min, rest)).toEqual([expect.stringMatching(/^engines\.sdk: min is 1\.2\.0 or later/)])
      for (const min of ['1.2.0', '1.2.1-beta.1', '1.10.0', '2.0.0']) expect(from(min, rest)).toEqual([])
    }
    expect(from('1.0.0', { auth: { method: 'token' }, grants: ['task-replies'], parts: { mcp: {}, channel: { capabilities: ['threads'] } } })).toEqual([])
  })

  it('refuses a field it does not know', () => {
    expect(phoneTextsSchema.safeParse({ link: 'https://example.com' }).success).toBe(false)
    expect(chatToolsSchema.safeParse({ delete: 'delete_room' }).success).toBe(false)
  })
})
