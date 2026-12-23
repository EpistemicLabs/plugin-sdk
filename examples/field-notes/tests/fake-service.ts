import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Note } from '../src/service'

/** A Field Notes service in memory: the tests never reach a real one. `first`: the id its notes count up from. */
export async function startFakeService({ apiKey = 'made-up-key', port = 0, first = 1 } = {}) {
  const notes: Note[] = []
  const add = (room: string, text: string, thread: string | null, author: string, own: boolean): Note => {
    const id = String(first + notes.length).padStart(16, '0')
    const note = { id, room, thread: thread ?? id, author, own, text }
    notes.push(note)
    return note
  }
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += String(chunk) }).on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const room = /^\/rooms\/([^/]+)\/notes$/.exec(url.pathname)?.[1]
      const answer = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      if (req.headers.authorization !== `Bearer ${apiKey}`) return answer(401, {})
      if (req.method === 'POST' && room) {
        const { text, thread } = JSON.parse(body) as { text: string; thread: string | null }
        if (room === 'closed') return answer(403, {})
        const note = add(decodeURIComponent(room), text, thread, 'Pandos', true)
        // The connection breaks after the note was taken.
        if (room === 'breaks') return res.destroy()
        // It took the note and sends the caller on to do it again.
        if (room === 'moved') return res.writeHead(307, { location: '/rooms/garden/notes' }).end()
        if (room === 'slow') return answer(408, {})
        return answer(200, note)
      }
      const after = url.searchParams.get('after') ?? ''
      return answer(200, notes.filter((note) => note.id > after && (!room || (note.room === decodeURIComponent(room) && note.thread === url.searchParams.get('thread')))))
    })
  })
  await new Promise<void>((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done))
  return {
    values: { apiKey, service: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
    notes,
    /** A person writes in a room: in a thread, or a new one. */
    write: (room: string, text: string, thread: string | null = null) => add(room, text, thread, 'Kim', false),
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections() }),
  }
}
