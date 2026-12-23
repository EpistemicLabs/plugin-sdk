import { describe, expect, it } from 'vitest'
import { chatToolsSchema, manifestTextProblems, phoneTextsSchema, TEXT_LIMITS } from '../src/manifest-texts'

const WHOLE = {
  auth: { method: 'device-link', phone: { devices: 'Notes › Settings › Devices', scan: 'Notes › Settings › Devices › Add', enterCode: 'Notes › Settings › Devices › Enter a code', notice: 'Öffne die App alle 14 Tage. 本当に。' } },
  parts: { mcp: {}, channel: { entry: 'channel.cjs', description: 'A note in a room a task holds wakes that task', chatTools: { read: 'read_room', link: 'link_room', send: 'post-note' } } },
}
const withText = (text: unknown) => ({ parts: { channel: { description: text } } })

describe('the texts of a plugin.json', () => {
  it('may say all of it, some of it, or nothing', () => {
    expect(manifestTextProblems(WHOLE)).toEqual([])
    expect(manifestTextProblems({ auth: { phone: { scan: 'Notes › Add' } }, parts: { channel: { chatTools: { read: 'read_room' } } } })).toEqual([])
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
    const phone = (texts: object) => manifestTextProblems({ auth: { phone: texts }, parts: {} })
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

  it('refuses a field it does not know', () => {
    expect(phoneTextsSchema.safeParse({ link: 'https://example.com' }).success).toBe(false)
    expect(chatToolsSchema.safeParse({ delete: 'delete_room' }).success).toBe(false)
  })
})
