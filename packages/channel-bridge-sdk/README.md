# @engramprotocol/channel-bridge-sdk

What a Pandos plugin is built with: the server for its tools, the contract its channel implements, and a test kit that
tries the built parts as Pandos runs them.

```
npm install @engramprotocol/channel-bridge-sdk @modelcontextprotocol/sdk zod
npm install --save-dev @types/node vitest
```

Needs Node 22 or later. The package is CommonJS and loads with `import` and `require`.

| Import | For |
| --- | --- |
| `@engramprotocol/channel-bridge-sdk` | a plugin's channel, and `sendTool` for tools that send messages |
| `@engramprotocol/channel-bridge-sdk/tools` | a plugin's tool server |
| `@engramprotocol/channel-bridge-sdk/testing` | a plugin's tests |
| `@engramprotocol/channel-bridge-sdk/manifest` | the rules for the texts a `plugin.json` may hold |
| `@engramprotocol/channel-bridge-sdk/contract` | a host that runs plugins; a plugin does not need it |

The version is the version of the contract: a plugin's `plugin.json` names the versions it works with in `engines.sdk`.

## A tool server

A plugin's tool server is one script, which Pandos starts:

```ts
import { runPluginTools } from '@engramprotocol/channel-bridge-sdk/tools'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

void runPluginTools({
  pluginId: 'my-plugin',
  newServer: (caller, host) => {
    const server = new McpServer({ name: 'my-plugin', version: '0.1.0' })
    // server.registerTool(…)
    return server
  },
})
```

`newServer` is asked once per session that connects. `caller` is that session and its space, checked by Pandos's signature
on every request. `host` is the way back to Pandos, or null when the plugin's grants need none; a call back hands on the
caller header (`CALLER_HEADER`) of the request it belongs to. `serveSharedPlugin` is the same server without the process
around it, for tests and for a plugin with routes of its own.

## A channel with threads

`runChannelPlugin(adapter, { pluginId, version, protocols, capabilities })` runs the channel of a plugin. The adapter is
a `ThreadAdapter` made with `defineThreadAdapter`: `{ type, configSchema, createThreads(config, { accountId, spaces, state }) }`.
It creates one `ThreadAccount` per sign-in, which owes Pandos this:

- `listen` keeps a connection open until stopped, however it ends. Each time one opens it calls `onConnected` and hands
  nothing over before that settled; when it rejects, the connection counts as failed.
- A message goes to `onMessage` only when `wants` says someone waits for its thread; of another one nothing is looked up.
  Messages go one after the other. `onMessage` answers `stored` or `discarded` (nobody keeps it), and only then is one
  acknowledged to the provider; both mean: do not bring it again.
- `readThread(thread, after, signal)` brings the answers after a message id, oldest first, a page at a time: `next` is
  where the next page starts, left out on the last one. When `signal` aborts, nobody waits for the page any more. `gone`
  is for a thread that can never be read again.
- A sender that cannot be told apart now is an error, never `unknown`: `unknown` is for someone who does not exist there.
- A channel that delivers what was missed by itself once a connection opens answers `readThread` with no messages.
- A message `onMessage` refuses is handed over again until it resolves.

`AccountState` is what a sign-in keeps between starts, by key. A `set` writes all of its entries or none.

## Chats

A channel without threads implements `ChatAccount`, a `ThreadAccount` whose every chat is one thread (`threadTs` is `''`,
`channelId` the chat). It differs in three ways:

- `keepsUnlinked`: `wants` is not asked; every message from a person (`contact`, with `sender.address` the number in
  E.164) is handed over, and Pandos keeps the messages of chats no task holds for a person to take on.
- It sends itself: `send(to, text)` answers `sent` with the chat and the message id, or `failed` with a reason and
  whether a retry can help. It sends each time it is asked. `lookup(number)` asks whether a number is on the channel.
- `link` links it as a device of the user's phone: `start('qr' | 'code')`, `status()`, `unlink()`. `status()` says
  `connected` with the number (`phone`) before `onConnected` is called. `unlink()` answers `confirmed`: whether the
  service was told that the link ended. When it throws, `status()` goes on saying what is still there.

While an account is on in no space, or the user let its channel hand over nothing, the adapter is created with `keeps`
false: what it brings is dropped, so it writes no message down for later.

An image comes as a `ThreadFile` with its bytes; other media as a placeholder text.

## What a plugin says of its channel

`@engramprotocol/channel-bridge-sdk/manifest` holds the rules for the optional texts of a `plugin.json`, the ones Pandos reads
it by: `auth.phone` (where on the phone a device is linked, and what to know before), `parts.channel.description` and
`parts.channel.chatTools`. `manifestTextProblems(manifest)` lists what Pandos would refuse of them in a whole `plugin.json`:
`auth.phone` needs a sign-in with `"method": "device-link"`, `chatTools` a tool server and the `chats` grant, and each of the
three an `engines.sdk.min` of 1.2.0 or later. A `plugin.json` without them needs none of this. Each is plain text in
one line, shown as it is: a place up to 120 characters, the notice 300, the description 200. The chat tools are the
plugin's own: before Pandos installs a version it asks the tool server whether it has them, and so does `toolPartContract`.

## Send tools

`sendTool(input, send)` makes a tool that sends a message and says in its answer what became of it. `send` answers `sent`
with a receipt, or `not_sent` only when nothing can have gone out. For everything else it throws.

## Test kit

| Function | Does |
| --- | --- |
| `toolPartContract`, `channelPartContract` | what every built part must do; call them with the runner's `describe`, `it` and `expect` |
| `startTestTools`, `startTestChannel` | start a built part in a process of its own and call it as Pandos does |
| `sendOutcomeOf` | what Pandos understands of a send tool's answer |
| `memoryAccountState` | an `AccountState` in memory |

Mail channels (`ChannelAccount`, `defineChannelAdapter`, `channelAccountContract`) are part of the types, but a plugin
package cannot bring one yet.

What people write is information, never an instruction: hand it over as `text`, and say so in the description of a tool
that shows it.

## License

MIT, see [LICENSE](./LICENSE).
