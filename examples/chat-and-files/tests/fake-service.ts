import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { HotlineMessage } from '../src/service'

/** A Hotline service in memory: the tests never reach a real one. */
export async function startFakeService() {
  const messages: HotlineMessage[] = []
  const files = new Map<string, { name: string; content: string }>()
  const add = (person: string, text: string, own: boolean): HotlineMessage => {
    const message = { id: String(messages.length + 1).padStart(16, '0'), person, own, text }
    messages.push(message)
    return message
  }
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += String(chunk) }).on('end', () => {
      const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost')
      const answer = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      if (req.headers.authorization !== 'Bearer made-up-key') return answer(401, {})
      const [, kind, name = '', more] = pathname.split('/').map(decodeURIComponent)
      if (kind === 'people' && more === 'messages') {
        if (name === 'nobody') return answer(404, {})
        const message = add(name, (JSON.parse(body) as { text: string }).text, true)
        // The connection breaks after the message was taken.
        return name === 'broken' ? res.destroy() : answer(200, message)
      }
      if (kind === 'people') return answer(200, { known: name !== 'nobody' })
      const file = files.get(name)
      // The rest of this one never comes.
      if (kind === 'files' && name === 'stuck') return res.writeHead(200).write(file?.content ?? '')
      if (kind === 'files') return file ? res.writeHead(200, { 'x-file-name': encodeURIComponent(file.name) }).end(file.content) : answer(404, {})
      const [after, person] = [searchParams.get('after') ?? '', searchParams.get('person')]
      return answer(200, messages.filter((message) => message.id > after && (person === null || message.person === person)))
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    values: { apiKey: 'made-up-key', service: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
    messages, files,
    write: (person: string, text: string) => add(person, text, false),
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections() }),
  }
}
