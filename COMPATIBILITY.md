# What stays compatible

| | Supported |
| --- | --- |
| SDK | the newest 1.x. A fix comes in a new version, not in an older one |
| Pandos | 0.31 and later, before 1.0 |
| Node | 22.12 or later, 24, or 26 and up, to build and test a plugin. Pandos runs it with its own Node, 22 or later |
| Channel protocol | 1 |
| `plugin.json` | `manifestVersion` 2 |

CI tests Node 22 and 24 on Linux. **Not tested by us: Node 26, macOS and Windows.** They are meant to work.

## A plugin that is built

A plugin holds the SDK it was built with, so a new version of the SDK changes nothing in it. Pandos has an SDK of its own inside. It
starts a plugin when that version is within the plugin's `engines.sdk`, and the two share a version of the channel protocol. So:

- `min` is the first SDK that knows the fields your `plugin.json` has, not the one you build with. For 1.5.0 that is 1.2.0, and 1.5.0 with an `oauth2` sign-in.
- `"below": "2.0.0"` holds for every 1.x.
- What an older Pandos does not know, it does not ask for. `identity()` of a channel is such a thing: without it on both sides, no thread of a
  replaced sign-in goes over to the new one.
- What it does not take, it does not say in `accepts` of a channel's context: files that are no image, messages of groups, and changes of
  messages. `chats.sendFile`, `chats.joinGroup` and `threads.link` of a tool answer `NOT_SUPPORTED` there.

## Versions

What is promised is what [`release/api.json`](./release/api.json) lists and the README describes, the rules of a `plugin.json`, the channel
protocol, and the key `pandos/send-receipt`. Nothing else in the package is: not its files, and not the wording of a message. Options
the README does not describe are not promised either, though the types have them, marked `@internal`: `routes`, `upgrade`, `refusal`, `idleMs`
and `port` of `serveSharedPlugin`, and the second argument of `pandosHost`. Pandos uses them itself.

| Version | May |
| --- | --- |
| 1.5.**x** | fix what does not do what the README says |
| 1.**x**.0 | add: a function, an optional field or option, a grant, a value in an answer. Code that handles an answer keeps a branch for one it does not know |
| **x**.0.0 | take away or change what was promised |

The part contracts may get a new check in a 1.x.0: it finds what Pandos already refuses or gets wrong.

## Before something goes

It is marked `@deprecated` in the types and named in [CHANGELOG.md](./CHANGELOG.md), with what to use instead, in a 1.x.0 that comes at least
90 days before the version without it. A plugin that is installed goes on running meanwhile. Only a weakness in security can make this shorter; the
change log then says so.
