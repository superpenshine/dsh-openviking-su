# dsh-openviking-su

Use several OpenViking accounts in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), one per conversation.

[dsh-memory-plugin](https://www.npmjs.com/package/@openviking/dsh-memory-plugin) (dmp) gives DSH its OpenViking memory, but it speaks as **one** account: the one in `~/.openviking/ovcli.conf`. Every conversation's messages are filed there, and the model's `mcp__openviking__*` tools search there.

This plugin adds what dmp leaves out:

- keep several OpenViking tokens, each verified against the server, in **Settings → OpenViking 账户**;
- pick an account for **each conversation** from a dropdown beside the permission control, under the composer;
- that conversation's messages are stored and recalled **under the account it chose**, and the model is offered **only that account's** OpenViking tools.

```
conversation A  →  default / default   ─┐
                                        ├─  three memories, three tool sets, never mixed
conversation B  →  Home / admin        ─┤
conversation C  →  team-b / shen       ─┘
```

Switching mid-conversation is fine: what was captured before the switch stays with the earlier account, what comes after goes to the new one. The choice is recorded in the conversation's log, so a reopened conversation keeps it.

## Requirements

- DSH 0.2.2-rc.1 or later (0.2.x).
- [`@openviking/dsh-memory-plugin`](https://www.npmjs.com/package/@openviking/dsh-memory-plugin) installed and configured. This plugin routes dmp's work; it does not replace it.
- An OpenViking server whose tokens answer `GET /health`.

## Install

```sh
dsh plugin add dsh-openviking-su
```

Then restart DSH once (the host half registers a command and an MCP proxy per account, which a page reload cannot add).

## Use

1. **Settings → OpenViking 账户** → add a token and paste it. After a short pause the row shows the `account / user` the server reports for it, and the token is stored. A row can be renamed or removed; the token text is never shown again.
2. In a conversation, open the account dropdown under the composer and choose an account. The choice applies to that conversation only. **默认** means dmp's own account, the one from `ovcli.conf`.

## How it works

dmp publishes its runtime as a Cordis service and never touches its HTTP client directly. This plugin wraps the runtime's methods so that a call is answered by a view of the runtime built for the conversation's account: its own client, its own session table, dmp's unmodified code. No shared object is ever swapped, so concurrent conversations cannot affect one another.

For the model's tools, one OpenViking MCP proxy is started per stored token, publishing under its own server name, and `tools.restrict` shows each conversation only the tools of its account.

Tokens are stored in plain text in `~/.dsh/dsh-openviking-su/tokens.json`, as decided for this plugin. Treat that file as you treat `ovcli.conf`.

## Known limits

- **Replaying unsent requests.** When the server is unreachable, dmp queues writes on disk and replays them later. That replay goes through dmp's own client, so queued writes are sent as the `ovcli.conf` account regardless of which conversation queued them.
- dmp must be installed before this plugin; without it this plugin does not load.

## Diagnose

A trace of what the host half did is written to `~/.dsh/dsh-openviking-su/trace.log`: start-up, each token verification, and whether the proxies came up.

When DSH itself will not start, the newest `crash-*-host.log` under `%APPDATA%\@deepseek-ai\dsh-desktop\logs\` names the file and line.

## Develop

```sh
npm test               # unit tests
npm run verify:routing # the real dmp runtime + the real stored tokens: which account each conversation sends as
```

No build step: plain ESM, `node:test`. The development notes, including the DSH plugin rules that cost real time, are in [dsh-openviking-su.md](./dsh-openviking-su.md).

## License

[MIT](./LICENSE)
