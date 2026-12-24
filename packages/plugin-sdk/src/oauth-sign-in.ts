import { z } from 'zod'
import type { PluginManifest } from './plugin-manifest'
import { plainText } from './manifest-texts'
import { knownFrom } from './versions'

/**
 * `auth` of a plugin.json with the method `oauth2`: where Pandos sends the user to sign in, and what it asks for there. The
 * plugin only describes the sign-in. Pandos runs it with the user's own OAuth client, keeps the client and the refresh token,
 * and hands the plugin access tokens that run out. Part of the check of a whole plugin.json (plugin-manifest.ts).
 */

/** The version of the SDK this method came with. One before it refuses a plugin.json that has it, and so does its Pandos. */
const OAUTH_SINCE = '1.4.0'

/** A name in the domain system: no IP address and no name of this computer, where Pandos would send secrets to whatever listens. */
const isDomain = (host: string): boolean => /^([a-z0-9_-]+\.)+[a-z][a-z0-9-]*$/.test(host) && !host.endsWith('.localhost')
/** As it is written is as it is called: no name or password, no query that could set what Pandos sets, no other spelling. */
function isPlainAddress(text: string): boolean {
  const url = URL.canParse(text) ? new URL(text) : null
  return url?.protocol === 'https:' && isDomain(url.hostname) && !url.username && !url.password && !/[?#]/.test(text) && (url.href === text || url.href === `${text}/`)
}
const addressSchema = z.string().max(500).refine(isPlainAddress, 'an https address in lower case at a domain name, without a user name, a query or a fragment')

/** What Pandos fills in itself, or what would stand in for it. */
const RESERVED_PARAMS: ReadonlySet<string> = new Set([
  'client_id', 'client_secret', 'client_assertion', 'client_assertion_type', 'redirect_uri', 'response_type', 'response_mode', 'scope', 'state', 'nonce',
  'code', 'code_challenge', 'code_challenge_method', 'code_verifier', 'grant_type', 'request', 'request_uri', 'registration', 'resource', 'login_hint',
  // More rights than `scopes` says, or a token for another use.
  'authorization_details', 'user_scope', 'optional_scope', 'claims', 'audience', 'dpop_jkt',
])
const paramSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, 'letters, digits, _, . and -').refine((name) => !(name in {}) && !RESERVED_PARAMS.has(name.toLowerCase()), 'Pandos sets this one itself')

export const oauthSignInSchema = z.strictObject({
  method: z.literal('oauth2'),
  /** Who the user signs in with. Pandos shows the address beside it. */
  provider: plainText(40),
  /** The provider's page where the user agrees. */
  authorizeUrl: addressSchema,
  /** Where Pandos gets and renews the tokens. */
  tokenUrl: addressSchema,
  /** What the user is asked to allow, as the provider names it. A provider that lists fewer in its answer does not end the sign-in: Pandos tells the user, and what lacks is refused later. */
  scopes: z.array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/, 'a scope as the provider names it, without a space')).min(1).max(50).refine((scopes) => new Set(scopes).size === scopes.length, 'each scope once'),
  /** What the provider's page needs beside the parameters of OAuth, such as Google's `access_type`. Pandos shows them to the user. */
  authorizeParams: z.record(paramSchema, plainText(200)).default({}),
  /** How the user makes their own OAuth client at the provider. Pandos shows it where it asks for the client's JSON. */
  clientSteps: plainText(500).optional(),
  /** Asked once with the new token, for the name the sign-in is shown by. `field`: the text at the top of the JSON it answers with. */
  account: z.strictObject({ url: addressSchema, field: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'letters, digits and _').refine((name) => !(name in {}), 'a field of the answer') }),
})
export type OAuthSignIn = z.infer<typeof oauthSignInSchema>

/** What of the rest of the plugin.json does not fit an OAuth sign-in. */
export function misfitsOfOAuth({ engines, auth, secrets, settings }: Pick<PluginManifest, 'engines' | 'auth' | 'secrets' | 'settings'>): Array<{ path: string[]; message: string }> {
  if (auth?.method !== 'oauth2') return []
  const found: Array<{ path: string[]; message: string }> = []
  if (!engines.sdk || !knownFrom(OAUTH_SINCE, engines.sdk.min)) found.push({ path: ['engines', 'sdk'], message: `min is ${OAUTH_SINCE} or later for an oauth2 sign-in: an earlier SDK does not know it` })
  for (const [at, kept] of Object.entries({ secrets, settings })) if (Object.keys(kept).length > 0) found.push({ path: [at], message: 'an oauth2 sign-in has none: the user signs in on the provider\'s page' })
  return found
}
