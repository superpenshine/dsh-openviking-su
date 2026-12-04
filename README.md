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
- [`@openviking/dsh-memory-plugin`](https://www.npmjs.com/package/@openviking/dsh-memory-plugin) **1.0 or later** (1.x), installed and configured. This plugin routes dmp's work; it does not replace it. dmp 0.5 worked differently, and this plugin no longer supports it.
- Node `^22.19.0 || >=24`, the range dmp 1.0 asks for.
- An OpenViking server whose tokens answer `GET /health`.

## Install

```sh
dsh plugin add dsh-openviking-su
```

Then restart DSH once (the host half registers a command and an MCP proxy per account, which a page reload cannot add).

If you had `0.1.0` before, name the version: `dsh plugin add dsh-openviking-su@0.2.0`. The installer resolves the bare name through a metadata cache that can keep answering with an old `latest` for many hours after a new version is out, and it does so without a word.

## Use

1. **Settings → OpenViking 账户** → add a token and paste it. After a short pause the row shows the `account / user` the server reports for it, and the token is stored. A row can be renamed or removed; the token text is never shown again.
2. In a conversation, open the account dropdown under the composer and choose an account. The choice applies to that conversation only. **默认** means dmp's own account, the one from `ovcli.conf`.

## How it works

dmp 1.0 runs every event through one function, and builds a fresh HTTP client for it from a config resolved inside dmp's own closure. Two things about that are still reachable:

- **dmp's `host` object**, whose `read` is called at the top of every event with the conversation's id. This plugin wraps it to note which account the conversation chose, and binds that to the current async context — the very one the rest of the event runs in.
- **`fetch`**, which every request to OpenViking finally goes through. This plugin wraps it to send that account's identity instead of dmp's, on every request under dmp's `/api/v1/`: the messages it writes, and the memory it recalls.

The note is set on every event, `null` when the conversation chose nothing, so a conversation can never inherit the account of one that ran before it.

dmp's own identity is read from dmp's own resolver, so this plugin never re-reads `ovcli.conf` and risks reading it differently.

For the model's tools, one OpenViking MCP proxy is started per stored token other than dmp's own, publishing under its own server name, and `tools.restrict` shows each conversation only the tools of its account.

Tokens are stored in plain text in `~/.dsh/dsh-openviking-su/tokens.json`. Treat that file as you treat `ovcli.conf`.

## Known limits

- dmp must be installed before this plugin; without it this plugin does not load.
- dmp's MCP proxy is one process for the whole profile, so the model's *default-account* tools (`mcp__openviking__*`) are the same for every conversation. A conversation that chose another account is shown that account's tools instead and not the default ones.

## Diagnose

A trace of what the host half did is written to `~/.dsh/dsh-openviking-su/trace.log`: start-up, each token verification, and whether the proxies came up.

When DSH itself will not start, the newest `crash-*-host.log` under `%APPDATA%\@deepseek-ai\dsh-desktop\logs\` names the file and line.

## Develop

```sh
npm test                 # unit tests
npm run verify:routing   # the real dmp 1.0 flow + the real stored tokens: which account each conversation's requests go out as
npm run verify:replay    # a write queued while the server was down, replayed as the conversation's account when it starts
```

Both checks talk to a local recorder, never to the real OpenViking server, and write nothing.

No build step: plain ESM, `node:test`. The development notes, including the DSH plugin rules that cost real time, are in [dsh-openviking-su.md](./dsh-openviking-su.md).

## License

[MIT](./LICENSE)
