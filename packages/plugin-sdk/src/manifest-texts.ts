import { z } from 'zod'
import type { PluginManifest } from './plugin-manifest'
import { compareCores, isVersion } from './versions'

/**
 * What a plugin.json says about its channel for people and agents to read: where to link a device on the phone, what the
 * channel does, and which of its tools work with chats. Part of the check of a
 * whole plugin.json (plugin-manifest.ts). Every field may be left out: Pandos then says it in general words.
 */

/** The most characters of each text. */
export const TEXT_LIMITS = { place: 120, notice: 300, description: 200 } as const

/** Line breaks, control and direction characters, and others nobody sees: with them a text could look like something else. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u

/** Shown as it is: no markup, no link, one line. */
const plainText = (max: number) => z.string().min(1).max(max).refine((text) => text === text.trim() && !UNSEEN.test(text), 'plain text in one line, with no space around it and no invisible characters')

/** `auth.phone` of a device-link sign-in. */
export const phoneTextsSchema = z.strictObject({
  /** Where the phone lists its linked devices, to remove one: "Notes › Settings › Devices". */
  devices: plainText(TEXT_LIMITS.place).optional(),
  /** Where the phone scans a QR code: "Notes › Settings › Devices › Add". */
  scan: plainText(TEXT_LIMITS.place).optional(),
  /** Where the phone takes a pairing code. */
  enterCode: plainText(TEXT_LIMITS.place).optional(),
  /** What a person has to know before they link their number. */
  notice: plainText(TEXT_LIMITS.notice).optional(),
})
export type PhoneTexts = z.infer<typeof phoneTextsSchema>

/** `parts.channel.description`: what the channel does, in one sentence without a full stop. */
export const channelDescriptionSchema = plainText(TEXT_LIMITS.description)

const toolNameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'the name of a tool')

/** `parts.channel.chatTools`: the plugin's own tools that Pandos names to an agent. */
export const chatToolsSchema = z.strictObject({
  /** Reads the messages of a chat. */
  read: toolNameSchema.optional(),
  /** Links a chat to the task of the session. */
  link: toolNameSchema.optional(),
  /** Sends a message in a chat. */
  send: toolNameSchema.optional(),
})
export type ChatToolNames = z.infer<typeof chatToolsSchema>

/** The version of the SDK these fields came with. One before it refuses a plugin.json that has them, and so does its Pandos. */
export const TEXTS_SINCE = '1.2.0'

/** What of these fields does not fit the rest of the plugin.json; `path`: the field to change. A missing `engines.sdk` is told by the check of the channel, which needs it anyway. */
export function misplacedTexts({ engines, auth, grants, parts: { mcp, channel } }: Pick<PluginManifest, 'engines' | 'auth' | 'grants' | 'parts'>): Array<{ path: string[]; message: string }> {
  const found: Array<{ path: string[]; message: string }> = []
  if (channel?.chatTools && !(mcp && grants.includes('chats'))) found.push({ path: ['parts', 'channel', 'chatTools'], message: 'chat tools are of a plugin with a tool server (parts.mcp) and the chats grant' })
  if (((auth?.method === 'device-link' && auth.phone) || channel?.description !== undefined || channel?.chatTools) && engines.sdk && !hasTexts(engines.sdk.min)) found.push({ path: ['engines', 'sdk'], message: `min is ${TEXTS_SINCE} or later for auth.phone, parts.channel.description and parts.channel.chatTools: an earlier SDK does not know them` })
  return found
}

/** Whether every SDK from `min` on knows these fields. */
function hasTexts(min: string): boolean {
  if (!isVersion(min)) return false
  const order = compareCores(min, TEXTS_SINCE)
  return order > 0 || (order === 0 && !min.includes('-'))
}
