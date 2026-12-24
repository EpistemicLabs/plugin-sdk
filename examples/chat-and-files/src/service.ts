/** The Hotline service, as far as the plugin needs it. In your plugin, this is the provider's API. */

export interface HotlineMessage {
  /** Later messages have greater ids, character by character. */
  id: string
  /** Who the chat is with: its id, and the address to write to. */
  person: string
  /** Written with this API key, by Pandos. */
  own: boolean
  text: string
}

/** The service said no before it did anything. */
export class Refused extends Error {}

const TIMEOUT_MS = 15_000
const FILE_TIMEOUT_MS = 5 * 60_000

export class HotlineService {
  constructor(private readonly address: string, private readonly apiKey: string, private readonly fileTimeoutMs = FILE_TIMEOUT_MS) {}

  async send(person: string, text: string): Promise<HotlineMessage> {
    return await (await this.ask(`/people/${encodeURIComponent(person)}/messages`, { text })).json() as HotlineMessage
  }

  async knows(person: string): Promise<boolean> {
    return (await (await this.ask(`/people/${encodeURIComponent(person)}`)).json() as { known: boolean }).known
  }

  /** The messages after an id, oldest first; of one person, or of all. */
  async after(id: string, person?: string, signal?: AbortSignal): Promise<HotlineMessage[]> {
    return await (await this.ask(`/messages?after=${encodeURIComponent(id)}${person === undefined ? '' : `&person=${encodeURIComponent(person)}`}`, null, signal)).json() as HotlineMessage[]
  }

  /** A file someone sent: its name, and its content as it comes. */
  async file(id: string): Promise<{ name: string; body: ReadableStream<Uint8Array> }> {
    // A large file takes longer than another answer, but not forever: `saveFile` waits for a service that stops sending.
    const response = await this.ask(`/files/${encodeURIComponent(id)}`, null, AbortSignal.timeout(this.fileTimeoutMs))
    if (!response.body) throw new Error('the service sent no file')
    return { name: decodeURIComponent(response.headers.get('x-file-name') ?? id), body: response.body }
  }

  private async ask(path: string, body: object | null = null, signal?: AbortSignal): Promise<Response> {
    const late = new AbortController()
    const timer = setTimeout(() => late.abort(), TIMEOUT_MS)
    try {
      const response = await fetch(new URL(path, this.address), {
        method: body ? 'POST' : 'GET',
        // Followed, a redirect would send the message, or the key, a second time to wherever it points.
        redirect: 'error',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        signal: signal ? AbortSignal.any([signal, late.signal]) : late.signal,
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      if (response.status >= 400 && response.status < 500 && response.status !== 408) throw new Refused(`the service refused (${response.status})`)
      if (!response.ok) throw new Error(`the service failed (${response.status})`)
      return response
    } finally {
      clearTimeout(timer)
    }
  }
}
