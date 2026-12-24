// A tool server that calls Pandos back, with the SDK and the MCP library as an author uses them.
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js')
const { z } = require('zod')
const { callerOf, runPluginTools } = require('../../../dist/tools.js')

const say = (text, isError = false) => ({ content: [{ type: 'text', text }], isError })
let kept = null

void runPluginTools({
  pluginId: 'notes-host',
  newServer: (_caller, host) => {
    const server = new McpServer({ name: 'notes-host', version: '0.3.0' })
    const tool = (name, inputSchema, run) => server.registerTool(name, { description: name, inputSchema }, async (input, extra) => {
      const caller = callerOf(extra)
      return host && caller ? run(input, caller) : say(host ? 'nobody calls' : 'no way back', true)
    })
    const told = ({ text, isError }) => say(text, isError)
    tool('write', { to: z.string(), text: z.string(), sendId: z.string().optional() }, async (input, caller) => told(await host.chats.send(caller, input)))
    tool('sendFile', { to: z.string(), file: z.object({ name: z.string(), mimeType: z.string(), data: z.string() }), caption: z.string().optional() }, async ({ to, file, caption }, caller) => (
      told(await host.chats.sendFile(caller, { to, file: { ...file, data: Uint8Array.from(Buffer.from(file.data, 'base64')) }, caption }))))
    tool('join', { invite: z.string() }, async (input, caller) => told(await host.chats.joinGroup(caller, input)))
    tool('read', { chat: z.string().optional() }, async (input, caller) => told(await host.chats.read(caller, input)))
    tool('find', { query: z.string() }, async (input, caller) => told(await host.chats.find(caller, input)))
    tool('link', { chat: z.string() }, async (input, caller) => told(await host.chats.link(caller, input)))
    tool('save', { name: z.string(), text: z.string() }, async ({ name, text }, caller) => say(JSON.stringify(await host.saveFile(caller, { name, body: new Blob([text]).stream() }))))
    // The mistake `reused` stands for, made in earnest.
    tool('keep', { chat: z.string() }, async ({ chat }, caller) => told(await host.chats.link((kept ??= caller), { chat })))
    return server
  },
})
