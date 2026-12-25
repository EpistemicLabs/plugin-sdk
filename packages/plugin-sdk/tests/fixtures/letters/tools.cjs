// A tool server on an OAuth sign-in: it has no secret, and asks Pandos for an access token.
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js')
const { z } = require('zod')
const { callerOf, runPluginTools } = require('../../../dist/tools.js')

const say = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] })

void runPluginTools({
  pluginId: 'letters',
  newServer: (_caller, host) => {
    const server = new McpServer({ name: 'letters', version: '0.1.0' })
    server.registerTool('token', { description: 'token', inputSchema: { refused: z.string().optional() } }, async ({ refused }) => say(await host.accessToken(refused)))
    server.registerTool('follow', { description: 'follow', inputSchema: { room: z.string() } }, async ({ room }, extra) => say(await host.threads.link(callerOf(extra), { conversationId: room, threadId: room, cursor: '0001', url: null })))
    server.registerTool('keep', { description: 'keep', inputSchema: { names: z.array(z.string()) } }, async ({ names }, extra) => {
      const saved = []
      for (const name of names) saved.push(await host.saveFile(callerOf(extra), { name, body: new Blob([name]).stream() }))
      return say(saved.map(({ outcome }) => outcome))
    })
    return server
  },
})
