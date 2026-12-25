# Changes

Versions follow [COMPATIBILITY.md](./COMPATIBILITY.md). 1.0.0 to 1.2.0 were never on npm: 1.3.0 is the first version there.

For the record: up to 1.2.0 the package was called `@engramprotocol/channel-bridge-sdk`. From 1.3.0 on it is `@pandos.ai/plugin-sdk`; nothing
is published under the earlier name.

## 1.5.0

Additions for plugins with an OAuth sign-in and for tools that link threads. A plugin built with 1.4.0 runs as before.

**New**

- `plugin.json`: the sign-in method `oauth2`. The plugin names the provider, its addresses, scopes and extra parameters; Pandos runs the sign-in and
  keeps the refresh token. `clientSteps` says how the user makes their OAuth client there. It needs `engines.sdk.min` 1.5.0.
  Its addresses are at a domain name, and a parameter that asks for more than `scopes` says is refused.
- An access token of that sign-in, for as long as it holds: `accessToken` of the `PandosHost` in a tool, and of what `createThreads` gets in a channel.
- `threads.link` of the `PandosHost`: links a thread that is there already to the caller's task, without sending. It needs the grant `task-replies`.
  A Pandos from before it is answered for with the code `NOT_SUPPORTED`, and `next('older')` of the test kit plays one.
- `saveFile` takes up to 25 files in one tool call, with the same caller. Before, the second one was refused.
- `startTestTools` and `startTestChannel` take `accessToken`, and `pandos.calls` holds linked threads as `link-thread`.

**Changed**

- `newServer` gets a `PandosHost` also for a plugin whose only grant is `task-replies`, and for one with an `oauth2` sign-in.

## 1.4.0

Additions for channels with chats. A plugin built with 1.3.0 runs as before, and one built with 1.4.0 runs on an older Pandos: it is told there what it cannot use.

**New**

- **Files.** A message can bring a file that is no image, with its name: `kind: 'file'` and `name` of a `ThreadFile`. A `ChatAccount` can send one: `sendFile`.
- **Groups.** A `ChatAccount` can join a group by an invitation: `joinGroup`. A group's message says so in `group`, with the member who wrote as its `sender`.
- **Quotes.** `replyTo` is the message another one answers.
- **Changes of a message**: `onChange` of a `ThreadListener` takes an edit, a deletion or a reaction. A message has an `id`, and its sender too, by which a change is
  matched. Pandos keeps no text and no file of a deleted message, and wakes the task once for an edit of one it has read.
- `accepts` of what `createThreads` gets: which of these the Pandos it runs in takes. An older one names none.
- `chats.sendFile` and `chats.joinGroup` of the `PandosHost`. A Pandos from before them is answered for with the code `NOT_SUPPORTED`: nothing was done.
- `MAX_FILE_BYTES`, the largest file that comes with a message or goes out to a chat: 10 MB.
- `startTestChannel` has `changes`, `chats.sendFile` and `chats.joinGroup`, says in `chats.find` whether a chat is a group, and takes `accepts` to play an older Pandos:
  one that refuses a file that is no image, takes the message of a group for one of a direct chat, and gets no changes.
  `pandos` of `startTestTools` takes files and invitations, and plays an older Pandos for the next call with `next('older')`.

**Look at your code where**

- it lists every `kind` of a `ThreadFile`: `file` is a new one. Pandos gives a plugin no `ThreadFile`, so this is about helpers and tests of your own.
- a test makes up the `chats` of a `PandosHost` by hand: it needs `sendFile` and `joinGroup` too.

## 1.3.0

**New**

- `manifestProblems` checks a whole `plugin.json` by the rules Pandos installs it by, and both part contracts call it. It takes the
  place of `manifestTextProblems`, which knew three fields.
- `runPluginTools` hands `newServer` a `PandosHost` in place of an address and a key: `saveFile`, and `chats.send`, `read`, `find` and
  `link`. What a refusal or an unknown outcome means is in the README. `callerOf` finds the caller of a tool call; `pandosHost` makes the same client for a test.
- `startTestTools` has `pandos`, a made-up Pandos the tools call back. It refuses what the real one refuses, and can lose an answer.
- `startTestChannel` has `chats.send` and `chats.find`, for a channel with chats. `send` says what became of the message as the channel's own `send` does.
- A channel can say whose account a sign-in is: `identity()` of a `ThreadAccount`. Pandos then hands the open threads of a sign-in that was
  replaced over to the new one of the same account. A thread stays where it is when that is not certain, or when an answer another open task has
  not read would be lost. It is asked before the connection stands too, and more than once, so it must not depend on it. A channel without it runs as before, and a Pandos without it never asks, so nothing goes over there. `startTestChannel` has `identity()` too, and the
  contract for channels checks that it stays the same after a restart.
- A second example, `examples/chat-and-files`.
- The README has every field and rule of a `plugin.json`.

**Fixed**

- `onConnected` passes its signal on: a catch-up ends as soon as its connection does. Before, the signal of a channel was not looked at.

**Taken away**, before the first version on npm

- `/contract`: only Pandos uses it.
- The types and functions for mail channels. A plugin package cannot bring one.
- What was not meant for plugins in the other imports. `release/api.json` lists what is left.

The key of a send receipt in a tool's answer, `pandos/send-receipt`, is final.

## 1.2.0

- `plugin.json`: each optional text may stand only where it means something, and needs `engines.sdk.min` 1.2.0.

## 1.1.0

- `plugin.json`: `auth.phone`, `parts.channel.description` and `parts.channel.chatTools`.

## 1.0.0

- The tool server, channels with threads and with chats, `sendTool`, and the test kit.
