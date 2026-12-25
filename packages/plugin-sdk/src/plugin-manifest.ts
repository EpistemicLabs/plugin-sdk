import { z } from 'zod'
import { CHANNEL_CAPABILITIES } from './channel-capabilities'
import { channelDescriptionSchema, chatToolsSchema, misplacedTexts, phoneTextsSchema, TEXTS_SINCE } from './manifest-texts'
import { misfitsOfOAuth, oauthSignInSchema } from './oauth-sign-in'
import { compareCores, isVersion } from './versions'

/**
 * A plugin.json (`manifestVersion` 2): what a plugin that comes as a package needs and what it asks for. It never says who
 * made it or how far it is trusted; one that tries is refused. These are the rules Pandos installs a package by, and the
 * same ones a plugin's own tests check it by (manifestProblems).
 *
 * Provider scopes (what the sign-in allows at the provider) and grants (what Pandos lets the plugin do) are apart: one is
 * free text shown to the user, the other a closed list.
 */

/**
 * What Pandos can let a plugin do. A new one is added here with the route or rule that checks it, never for one plugin.
 *
 *   session-files  store a file in the calling session's files folder
 *   chats          send texts and files, read and find chats, and join groups of its own channel for the calling session
 *   task-replies   have replies to what it sent for a task reach that task and wake it
 *   inbox          hand messages no task holds to the user's Inbox
 */
export const HOST_GRANTS = ['session-files', 'chats', 'task-replies', 'inbox'] as const
export type HostGrant = (typeof HOST_GRANTS)[number]

/** A name every object has (constructor) would be found in records that do not hold it. */
const ownName = (name: string): boolean => !(name in {})
const RESERVED = 'choose another name: this one is reserved'
const once = (values: readonly unknown[]): boolean => new Set(values).size === values.length

const versionSchema = z.string().max(100).refine(isVersion, 'a version such as 1.2.3 or 1.2.3-beta.1')
/** From `min` (itself included) up to `below`, whose own pre-releases are already outside. */
const rangeSchema = z
  .strictObject({ min: versionSchema, below: z.string().regex(/^\d+\.\d+\.\d+$/) })
  .refine(({ min, below }) => !isVersion(below) || !isVersion(min) || compareCores(min, below) < 0, 'min must be before below')

/** Lower case, digits and dashes: it names folders, config keys and MCP servers. */
export const pluginIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'lower case letters, digits and dashes, starting with a letter')

/** A woken session reads it, so it holds no line break or colon a sentence of its own could start with. */
const nameSchema = z.string().max(60).regex(/^[\p{L}\p{N}](?:[\p{L}\p{N} .&'+-]*[\p{L}\p{N}.+])?$/u, 'letters, digits, spaces and . & \' + -')
const labelSchema = z.string().min(1).max(80)
/**
 * What the cockpit itself keeps among a sign-in's values, or writes beside them for the channel bridge.
 * A plugin's value under such a name would be shown, sent or deleted as that.
 */
const HOST_KEYS: ReadonlySet<string> = new Set([
  'address', 'relayKey', 'credentialsFile', 'tokenFile',
  'accessToken', 'refreshToken', 'expiresAt', 'tokenEndpoint', 'revocationEndpoint', 'clientId', 'clientSecret', 'resource',
  'type', 'accountId', 'space', 'spaces',
])
const keySchema = z.string().regex(/^[a-z][A-Za-z0-9]{0,63}$/, 'letters and digits, starting with a small letter').refine(ownName, RESERVED)
/** A file of the package: forward slashes, no step up, no hidden folder. */
const entrySchema = z.string().max(200).regex(/^(?:[A-Za-z0-9_][A-Za-z0-9._-]*\/)*[A-Za-z0-9_][A-Za-z0-9._-]*\.(?:js|cjs|mjs)$/, 'a script inside the package')

/** The cockpit's own variables and placeholders are not a plugin's to set. */
const envSchema = z.record(
  z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'letters, digits and _, starting with no digit').refine((name) => !/^(?:EML_|COCKPIT_)/i.test(name), 'choose another name: EML_ and COCKPIT_ are for Pandos'),
  z.union([
    z.string().refine((text) => !text.includes('${'), 'no placeholders'),
    z.strictObject({ secret: keySchema }),
    z.strictObject({ setting: keySchema }),
  ]),
)

const settingSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), label: labelSchema, required: z.boolean().default(false) }),
  z.strictObject({ type: z.literal('boolean'), label: labelSchema, required: z.boolean().default(false) }),
  z.strictObject({ type: z.literal('choice'), label: labelSchema, required: z.boolean().default(false), choices: z.array(z.string().min(1).max(80)).min(1).max(50) }),
])

const toolPartSchema = z.strictObject({
  entry: entrySchema,
  serverName: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).refine(ownName, RESERVED).optional(),
  env: envSchema.default({}),
  /** The tools that send a message: each answers with a send receipt, and one without is an unknown outcome. */
  sendTools: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(50).default([]),
})

const channelPartSchema = z.strictObject({
  entry: entrySchema,
  /** The versions of the channel protocol it speaks. */
  protocols: z.array(z.int().positive()).min(1).refine(once, 'each protocol once'),
  /** `threads` or `chats`: how its conversations work; `device-link`: it is linked as a device of a phone. */
  capabilities: z.array(z.enum(CHANNEL_CAPABILITIES)).min(1).refine(once, 'each capability once'),
  /** The secrets its process gets; no other is passed to it. */
  secrets: z.array(keySchema).default([]),
  /** What it does, for the user; left out, Pandos says what every channel does. */
  description: channelDescriptionSchema.optional(),
  /** The plugin's own tools that read, link and send its chats: Pandos names them to an agent. They are looked for when it is installed. */
  chatTools: chatToolsSchema.optional(),
})

const fieldsSchema = z.strictObject({
  manifestVersion: z.literal(2),
  id: pluginIdSchema.refine(ownName, RESERVED),
  version: versionSchema,
  name: nameSchema,
  description: z.string().max(400).default(''),
  engines: z.strictObject({ pandos: rangeSchema, sdk: rangeSchema.optional(), node: rangeSchema }),
  platforms: z.union([z.literal('any'), z.array(z.enum(['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'])).min(1)]),
  /** Kept with a sign-in, owner-only, and passed only to the parts that name them. */
  secrets: z.record(keySchema, z.strictObject({ label: labelSchema, optional: z.literal(true).optional() })).default({}),
  /** Kept with a sign-in, and no secret. The channel gets them all. */
  settings: z.record(keySchema, settingSchema).default({}),
  auth: z
    .discriminatedUnion('method', [
      z.strictObject({ method: z.literal('token'), providerScopes: z.array(z.string().min(1).max(200)).default([]) }),
      /** `phone`: where on the phone a device is linked and ended, and what to know before. */
      z.strictObject({ method: z.literal('device-link'), phone: phoneTextsSchema.optional() }),
      oauthSignInSchema,
    ])
    .optional(),
  grants: z.array(z.enum(HOST_GRANTS)).refine(once, 'each grant once').default([]),
  parts: z.strictObject({ mcp: toolPartSchema.optional(), channel: channelPartSchema.optional() }),
})
export type PluginManifest = z.infer<typeof fieldsSchema>

const manifestSchema = fieldsSchema.superRefine((manifest, context) => {
  for (const { path, message } of contradictions(manifest)) context.addIssue({ code: 'custom', path, message })
})

type Contradiction = { path: string[]; message: string }

/** What in a manifest does not fit together. */
function contradictions(manifest: PluginManifest): Contradiction[] {
  const { auth, engines, grants, parts, secrets, settings } = manifest
  const found: Contradiction[] = []
  const refuse = (path: string[], message: string) => { found.push({ path, message }) }
  const asks = (grant: HostGrant) => grants.includes(grant)
  const can = (capability: (typeof CHANNEL_CAPABILITIES)[number]) => parts.channel?.capabilities.includes(capability) ?? false

  if (!parts.mcp && !parts.channel) refuse(['parts'], 'a plugin needs at least one part')
  if (parts.channel) {
    const at = ['parts', 'channel', 'capabilities']
    if (can('threads') === can('chats')) refuse(at, 'a channel has either threads or chats')
    if (!asks('task-replies')) refuse(['grants'], 'a channel needs task-replies')
    if (can('chats') && !asks('inbox')) refuse(['grants'], 'a channel with chats needs inbox')
    if (!auth) refuse(['auth'], 'a channel needs a sign-in')
    if (!engines.sdk && auth?.method !== 'oauth2') refuse(['engines', 'sdk'], `a plugin with a channel needs engines.sdk; use min ${TEXTS_SINCE}, below 2.0.0`)
  }
  if (can('device-link') !== (auth?.method === 'device-link')) refuse(['auth'], 'a device-link sign-in and the device-link capability come together')
  if (can('device-link') && !can('chats')) refuse(['parts', 'channel', 'capabilities'], 'a device-link channel has chats: only those can be linked to a phone')
  for (const grant of ['chats', 'inbox'] as const) if (asks(grant) && !can('chats')) refuse(['grants'], `${grant} is for a plugin whose channel has chats`)
  if (asks('task-replies') && !parts.channel) refuse(['grants'], 'task-replies is for a plugin with a channel')
  if (parts.mcp?.sendTools.length) {
    if (can('chats')) refuse(['parts', 'mcp', 'sendTools'], 'a channel with chats sends through the chats grant, which links the chat itself')
    else if (!(parts.channel && runsPerSignIn(manifest))) refuse(['parts', 'mcp', 'sendTools'], 'a receipt links replies only to a sign-in with a channel')
  }
  for (const { path, message } of [...misplacedTexts(manifest), ...misfitsOfOAuth(manifest)]) refuse(path, message)
  if (auth?.method === 'token' && !Object.values(secrets).some((secret) => !secret.optional)) refuse(['auth'], 'a token sign-in needs a secret')
  if (!auth && Object.keys({ ...secrets, ...settings }).length > 0) refuse(['auth'], 'secrets and settings are kept with a sign-in')
  for (const [at, kept] of Object.entries({ secrets, settings })) for (const key of Object.keys(kept)) if (HOST_KEYS.has(key)) refuse([at, key], 'choose another name: Pandos keeps a value of its own under this one')
  for (const key of Object.keys(settings)) if (Object.hasOwn(secrets, key)) refuse(['settings', key], 'choose another name: a secret has this one')

  const used = new Set(parts.channel?.secrets)
  for (const key of used) if (!Object.hasOwn(secrets, key)) refuse(['parts', 'channel', 'secrets'], `${key} is not declared`)
  for (const [name, value] of Object.entries(parts.mcp?.env ?? {})) {
    if (typeof value === 'string') continue
    if ('secret' in value) used.add(value.secret)
    const [key, declared] = 'secret' in value ? [value.secret, secrets] : [value.setting, settings]
    if (!Object.hasOwn(declared, key)) refuse(['parts', 'mcp', 'env', name], `${key} is not declared`)
  }
  for (const key of Object.keys(secrets)) if (!used.has(key)) refuse(['secrets', key], 'no part uses it')
  return found
}

/** Whether its tool server runs once per sign-in: when it gets something kept with one, or the access tokens of one. Else once for the plugin. */
export function runsPerSignIn(manifest: Pick<PluginManifest, 'auth' | 'parts'>): boolean {
  return manifest.auth?.method === 'oauth2' || Object.values(manifest.parts.mcp?.env ?? {}).some((value) => typeof value !== 'string')
}

/** A name that may not be used is told by what is wrong with it, not only that it is. */
const problemsOf = (error: z.ZodError): string[] => error.issues.map((issue) => `${issue.path.join('.') || 'manifest'}: ${issue.code === 'invalid_key' ? issue.issues[0].message : issue.message}`)

export type ManifestResult = { ok: true; manifest: PluginManifest } | { ok: false; reason: string }

/** The manifest with what it leaves out filled in, or why Pandos refuses it. */
export function readManifestV2(raw: unknown): ManifestResult {
  const parsed = manifestSchema.safeParse(raw)
  return parsed.success ? { ok: true, manifest: parsed.data } : { ok: false, reason: problemsOf(parsed.error).join('; ') }
}

/** What Pandos would refuse of a plugin.json, each with the field it is about; empty when it takes it. */
export function manifestProblems(raw: unknown): string[] {
  const parsed = manifestSchema.safeParse(raw)
  return parsed.success ? [] : problemsOf(parsed.error)
}
