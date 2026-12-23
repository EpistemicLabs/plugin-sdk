// A tool server without the MCP library; a flaw (from one of the few variables it gets) makes it break one rule.
const { createPublicKey, verify } = require('crypto')
const http = require('http')

const flaw = process.env.TZ?.startsWith('flaw-') ? process.env.TZ.slice(5) : ''
const { EML_MCP_HTTP_KEY, EML_CALLER_AUDIENCE, EML_CALLER_PUBLIC_KEY, NOTES_KEY, NOTES_PLACE } = process.env
if (flaw === 'needs-key' && !NOTES_KEY) process.exit(3)
const publicKey = createPublicKey({ key: Buffer.from(EML_CALLER_PUBLIC_KEY, 'base64url'), format: 'der', type: 'spki' })

function callerOf(token = '') {
  const [header, claims, signature] = token.split('.')
  if (!signature || !verify(null, Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, 'base64url'))) return null
  const caller = JSON.parse(Buffer.from(claims, 'base64url'))
  return caller.aud === EML_CALLER_AUDIENCE ? caller : null
}
let moved = 0
const answers = {
  initialize: () => ({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '0' } }),
  'tools/list': () => ({ tools: [flaw === 'no-send-tool' ? 'other' : 'post_note', flaw === 'no-chat-tool' ? 'another' : 'read_room'].map((name) => ({ name, inputSchema: { type: 'object' } })) }),
  'tools/call': ({ arguments: { text } }, caller) => ({
    content: [{ type: 'text', text: `${text} in the ${NOTES_PLACE}, for ${caller.task}, with ${NOTES_KEY}` }],
    _meta: { 'pandos/send-receipt': { version: 1, outcome: 'sent', conversationId: 'garden', threadId: 'n-1', messageId: 'n-1', cursor: '0001', url: null } },
  }),
}
http.createServer((req, res) => {
  let text = ''
  req.on('data', (chunk) => { text += chunk }).on('end', () => {
    if (req.method !== 'POST') return res.writeHead(405).end()
    const { id, method, params } = JSON.parse(text)
    if (req.headers.authorization !== `Bearer ${EML_MCP_HTTP_KEY}` && flaw !== 'open') return res.writeHead(401).end()
    const caller = callerOf(req.headers['x-eml-caller'])
    if (!caller) return res.writeHead(flaw === 'forbids' ? 403 : 409).end()
    if (id === undefined) return res.writeHead(202).end()
    if (method === 'tools/call' && flaw === 'moves' && ++moved === 1) return res.writeHead(307, { location: '/mcp' }).end()
    const answer = JSON.stringify({ jsonrpc: '2.0', id, ...(answers[method] ? { result: answers[method](params, caller) } : { error: { code: -32601, message: 'no such method' } }) })
    if (method === 'tools/list') return res.writeHead(200, { 'content-type': 'application/json' }).end(answer)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's-1' }).end(`event: ${method === 'tools/call' && flaw === 'names-events' ? 'progress' : 'message'}\ndata: ${answer}\n\n`)
  })
}).listen(0, '127.0.0.1', function () {
  if (flaw !== 'silent') console.log(`EML_MCP_LISTENING ${this.address().port}`)
  else process.exit(3)
})
process.stdin.on('end', () => process.exit(flaw === 'fails-at-end' ? 1 : 0)).resume()
