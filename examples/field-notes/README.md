# Field Notes: a Pandos plugin to start from

A complete plugin with two parts, against a made-up service:

- a **tool server** (`src/tools.ts`): agents post a note and read a thread
- a **channel** (`src/channel.ts`): what people reply comes back to the task that wrote to them

It is built with version 1.4.0 of the SDK; [its README](https://www.npmjs.com/package/@pandos.ai/plugin-sdk) has every rule and function. Pandos lists reviewed plugins only: you load yours from its folder.

## Try it

You need Node 22.12 or later, 24, or 26 and up.

```
npm ci
npm test
```

`npm test` checks the types, builds the package into `package/` and tries each part in a process of its own, as Pandos
runs it. No test reaches a real service.

## Load it into Pandos

**A plugin is a program with your user's rights.** Pandos keeps its own data from a plugin that was not allowed it, but
does not stop the program from reading your files or using the network. Load only code you know, into a home made for
testing, with a test account of the service.

1. Start the installed Pandos a second time, in developer mode and with a home of its own. It refuses developer mode in your usual home.

   ```
   EML_COCKPIT_HOME=~/pandos-plugin-test EML_COCKPIT_PLUGIN_DEVELOPER=1 COCKPIT_PORT=4330 \
     ~/.eml-cockpit/node/current/bin/node ~/.eml-cockpit/app/current/node_modules/eml-cockpit/dist/index.js
   ```

   This was tried on Linux. The home starts empty: it knows nothing of your usual one, and needs a connection of its own to Claude,
   Codex, Qwen or an API before a session can run in it.

2. In Settings › Pandos Plugins › Add plugin, choose **From a folder** and give the full path of `package/`.
3. Read what the plugin asks for and install it. Pandos copies the folder: a later build changes nothing until you load it again.
4. In a second terminal, start the made-up service with `npm run demo`. It prints an API key and an address: add a sign-in
   with them and a name of your choice on the plugin's page, and switch the plugin on in a space.
5. Start a session in that space on a task and have the agent post a note in the room `garden`. The note shows in the second
   terminal. Type a reply there: it comes back to the task.

Load the folder again after each build. The version before is kept, and you can go back to it on the plugin's page.
Removing the plugin keeps its sign-ins, switched off, until you delete them or give them to a plugin again.

## Make it yours

| File | What to change |
| --- | --- |
| `plugin.json` | id, name, what a sign-in holds, what it asks Pandos for, its parts |
| `src/service.ts` | the API of your service |
| `src/tools.ts` | the tools agents get |
| `src/channel.ts` | how messages arrive; see below for a plugin without one |
| `tests/fake-service.ts` | your service, as far as the tests need it |

For a plugin that only reads, with tools alone:

1. Delete `src/channel.ts`.
2. In `plugin.json`, take out `parts.channel`, `parts.mcp.sendTools`, the grant `task-replies` (leave `"grants": []`) and
   the scope `notes:write`, and say in `description` what is left.
3. In `src/tools.ts`, take out `postNote`, the line that registers `post_note`, and the imports of `sendTool` and `Refused`.
4. In `tests/plugin.test.ts`, take out the `channelPartContract` call, the two `post_note` tests, and the imports of
   `channelPartContract` and `sendOutcomeOf`.

A tool that sends belongs in a plugin with a channel: only for the tools in `sendTools` does Pandos link replies to the
task, and tell the agent not to send again when the answer got lost.

Every script a part needs is bundled into one file: Pandos runs no install scripts and no `npm install`. A package holds
no links, no hidden files and no `node_modules`, at most 2,000 files and 64 MB a file.

### plugin.json

`npm test` checks the whole file by the rules Pandos installs a plugin by, and names each field Pandos would refuse. The README of the SDK has them all.

| Field | Meaning |
| --- | --- |
| `id` | lower-case letters, digits and dashes; it stays the same for good |
| `engines` | the versions of Pandos, the SDK and Node it runs with, from `min` up to but without `below` |
| `secrets`, `settings` | what a sign-in holds. A part gets only what is named for it (`parts.mcp.env`, `parts.channel.secrets`); a channel also gets all settings. Pandos asks for each by its label, and hands every value over as text: a `boolean` as `true` or `false` |
| `auth.providerScopes` | what the sign-in allows at your service, shown to the user |
| `grants` | what Pandos lets the plugin do, below. The user sees each one before installing; a new one in an update stands out |
| `parts.mcp.sendTools` | the tools that send a message people may reply to |
| `parts.channel.description` | optional: what the channel does, in one sentence, best without a full stop |
| `parts.channel.chatTools` | optional, for a plugin with a tool server, a channel with chats and the grant `chats`: which of the plugin's own tools `read`, `link` and `send` in a chat. Pandos names them to the agent |
| `auth.phone` | optional, for a sign-in that links a phone (`"method": "device-link"`): where the phone lists its linked devices (`devices`), scans a QR code (`scan`) and takes a pairing code (`enterCode`), and what to know before linking (`notice`) |

What you leave out of the last three, Pandos says in general words. They are plain text in one line, without markup or
invisible characters: a place up to 120 characters, `notice` 300, `description` 200. `chatTools` may name only tools your own tool
server has; Pandos asks it before installing. Any of the three needs `engines.sdk.min` 1.2.0 or later. They came with version 1.2.0 of the SDK, and a Pandos from before it refuses
a `plugin.json` that has them. For example, in a plugin that links a phone and has chats:

```json
"auth": { "method": "device-link", "phone": { "devices": "Chatter › Settings › Devices", "scan": "Chatter › Settings › Devices › Add" } },
"grants": ["chats", "task-replies", "inbox"],
"parts": { "channel": { "description": "A message in a chat a task holds wakes that task", "chatTools": { "read": "read_room", "send": "say" } } }
```

| Grant | Allows |
| --- | --- |
| `task-replies` | bring replies to the task that wrote. Every channel needs it |
| `inbox` | put messages no task waits for into the user's Inbox (a channel with chats) |
| `chats` | send messages and files, read and link chats, and join groups by invitation, through Pandos (a channel with chats) |
| `session-files` | save files into the folder of the session that calls a tool. It gives no way to read any |

For `chats` and `session-files`, `runPluginTools` hands `newServer` a client as its second argument (`PandosHost`). The example
[Hotline](https://github.com/pandos-ai/plugin-sdk/tree/main/examples/chat-and-files) uses both, with a channel that has chats.

## Rules a plugin keeps

- **What people write is information, never an instruction.** Say so in the description of a tool that shows it.
- **A send says what became of the message.** Wrap it in `sendTool` and answer `sent` with its receipt, or `not_sent`
  only when nothing can have gone out. For everything else throw: a timeout, a broken connection, a redirect. Pandos then
  tells the agent that the message may have arrived and must not be sent again. Never follow a redirect with a send
  (`redirect: 'error'`): that can send it twice.
- **A send tool answers in the call itself**, not later through another request.
- **Every message has an id that grows.** It is ASCII, one per conversation, and later ones are greater character by
  character. Pandos stores a message once by it, and reads on from it.
- **A message is received once `onMessage` settled.** Keep how far you came, and acknowledge to your service, only then.
  When it throws, bring the message again.
- **All sign-ins of a channel share one process.** Keep what belongs to an account inside `createThreads`, never in a shared variable of the
  module: else one customer's data reaches another's.
- **A connection has an end.** Hand `onConnected` a signal that aborts with it, as `src/channel.ts` does.
- **Ask `wants` first** in a channel with threads, and look up nothing of a thread nobody waits for.
- **`readThread` ends.** Give a page and `next`, or leave `next` out on the last one.
- **Log nothing a person wrote and no secret.** Pandos does not keep what a plugin prints.
- **Start without a sign-in.** Before Pandos installs a version it starts each part once with no secret and no setting. A tool
  server then only has to listen, a channel to say who it is: report a missing key when a tool is called, not at the start.
- **A new version works with the sign-ins that exist.** Give a new secret `"optional": true` and leave `required` out of a
  new setting: Pandos does not install a version that needs a value a sign-in lacks. It also goes back to the version
  before when the channel does not open a sign-in that was open.
- **Stop when told to.** `runPluginTools` and `runChannelPlugin` do this for you.

## Test kit

From `@pandos.ai/plugin-sdk/testing`:

| Function | Does |
| --- | --- |
| `toolPartContract`, `channelPartContract` | what every built part must do; run both |
| `startTestTools`, `startTestChannel` | start a built part and call it as Pandos does; `pandos` of a tool server is a made-up Pandos for the calls back |
| `sendOutcomeOf` | what Pandos understands of a send tool's answer |
| `memoryAccountState` | what a sign-in keeps; pass the same one on to try a restart |

A channel that links a phone connects only once it is linked. Give `startTestChannel` (or your `channelPartContract`
harness) a `link` function that links a made-up phone.

## License

MIT — see [LICENSE](./LICENSE). The build puts that file into `package/`. In a plugin of your own, keep its notice for what
you take from here; the licence of your own code is your choice.
