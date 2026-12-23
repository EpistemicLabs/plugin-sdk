// A registry in memory on loopback, as far as `npm publish` and `npm install` need one, to try a release before it is made.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

export async function startRegistry() {
  const packages = new Map()
  const archives = new Map()
  let url = ''
  const server = createServer(async (req, res) => {
    const answer = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1)
    if (req.method === 'GET' && archives.has(path)) return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(archives.get(path))
    if (req.method === 'GET') return packages.has(path) ? answer(200, packages.get(path)) : answer(404, { error: 'Not found' })
    if (req.method !== 'PUT') return answer(405, { error: 'not here' })
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const sent = JSON.parse(Buffer.concat(chunks))
    const known = packages.get(path) ?? { _id: path, name: path, versions: {}, 'dist-tags': {} }
    for (const [version, manifest] of Object.entries(sent.versions)) {
      if (known.versions[version]) return answer(403, { error: `You cannot publish over the previously published versions: ${version}.` })
      const [attachment] = Object.values(sent._attachments)
      const bytes = Buffer.from(attachment.data, 'base64')
      const at = `${path}/-/${path.split('/').pop()}-${version}.tgz`
      archives.set(at, bytes)
      const dist = { tarball: `${url}/${at}`, shasum: createHash('sha1').update(bytes).digest('hex'), integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` }
      known.versions[version] = { ...manifest, dist }
    }
    // As npm does it: the first version of a package is `latest` too, whatever tag it came with.
    known['dist-tags'] = { latest: Object.keys(sent.versions)[0], ...known['dist-tags'], ...sent['dist-tags'] }
    packages.set(path, known)
    return answer(201, { ok: true })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  url = `http://127.0.0.1:${server.address().port}`
  return { url, close: () => new Promise((done) => { server.close(done); server.closeAllConnections() }) }
}
