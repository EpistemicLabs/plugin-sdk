/** The Field Notes service, as far as the plugin needs it. In your plugin, this is the provider's API. */

export interface Note {
  /** Later notes have greater ids, character by character: it is also the cursor replies are read on from. */
  id: string
  room: string
  /** The note its thread began with. */
  thread: string
  author: string
  /** Posted with this API key, by Pandos. */
  own: boolean
  text: string
}

/** The service said no before it did anything. */
export class Refused extends Error {}

const TIMEOUT_MS = 15_000

export class NotesService {
  constructor(private readonly address: string, private readonly apiKey: string) {}

  post(room: string, text: string, thread: string | null): Promise<Note> {
    return this.ask(`/rooms/${encodeURIComponent(room)}/notes`, { text, thread })
  }

  /** The notes after an id, oldest first; from the start for `''`. */
  after(id: string, signal?: AbortSignal): Promise<Note[]> {
    return this.ask(`/notes?after=${encodeURIComponent(id)}`, null, signal)
  }

  thread(room: string, thread: string, after: string, signal?: AbortSignal): Promise<Note[]> {
    return this.ask(`/rooms/${encodeURIComponent(room)}/notes?thread=${encodeURIComponent(thread)}&after=${encodeURIComponent(after)}`, null, signal)
  }

  private async ask<T>(path: string, body: object | null, signal?: AbortSignal): Promise<T> {
    const limit = AbortSignal.timeout(TIMEOUT_MS)
    const response = await fetch(new URL(path, this.address), {
      method: body ? 'POST' : 'GET',
      // Followed, a redirect would send the note, or the key, a second time to wherever it points.
      redirect: 'error',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    // 408: it gave up on the request, which may have reached it.
    if (response.status >= 400 && response.status < 500 && response.status !== 408) throw new Refused(`the service refused (${response.status})`)
    if (!response.ok) throw new Error(`the service failed (${response.status})`)
    return await response.json() as T
  }
}
