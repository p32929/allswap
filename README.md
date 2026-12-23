# allswap

[![npm](https://img.shields.io/npm/v/allswap)](https://www.npmjs.com/package/allswap) [![tests](https://github.com/p32929/allswap/actions/workflows/test.yml/badge.svg)](https://github.com/p32929/allswap/actions/workflows/test.yml)

**All swap: one account switcher and usage dashboard for all the popular AI coding CLIs.**

![allswap dashboard](https://raw.githubusercontent.com/p32929/allswap/main/docs/screenshots/dashboard.png)

Keep several accounts for Claude Code, Codex, Copilot, Kiro, Cursor and more. See how much is left on each one, switch with one key, and let auto mode move you to the next account before you hit a limit.

## Install

```sh
npm i -g allswap
```

Then run `allswap`, or the short alias `aswap`. Check your version with `aswap --version`.

Requires Node.js 22.5 or newer. Works on macOS, Linux and Windows.

## Usage

```sh
aswap
```

| Key | Action |
|---|---|
| `↑` `↓` | move |
| `enter` | switch to the selected account |
| `a` | add an account to the selected tool (runs the tool's own login, then saves it) |
| `l` | sign in again to the selected account (when its login has expired) |
| `d` | remove a saved account |
| `t` | turn auto mode on / off (starts off every time you open aswap) |
| `r` | refresh usage |
| `p` | switch between % used (default) and % left (remembered) |
| `k` | close the tool if it's running |
| `u` | update aswap (shown when a new version is out) |
| `q` | quit |

With auto mode on, usage is refreshed every 7 minutes and the header counts down to the next check (`next check 4:32`); press `r` to refresh any time. Bars show what's **left** (green) and **used** (red), plus when each limit resets (`↻`). Numbers show **% used** by default; press `p` to switch to % left (aswap remembers your choice).

## Auto mode

Press `t` in the dashboard, or run it in a terminal:

```sh
aswap auto             # keep switching automatically; prints "next check in N min" each minute (Ctrl+C to stop)
aswap auto --dry-run   # only show what it would do
```

Every 7 minutes, for each tool with 2+ accounts:

- At **95% used**, it switches to another account right away.
- It uses the account that **resets soonest** first, so no quota goes to waste.
- Accounts that reset at about the same time are used evenly: 50%, then 75%, then 95%.
- It waits at least **45 minutes** between normal switches.
- If a tool is running when it switches, it tells you to restart it. Desktop notifications are optional (asked once).

## Commands

```sh
aswap <tool> add                 # add an account
aswap <tool> list                # saved accounts (* = active)
aswap <tool> status              # who is logged in
aswap <tool> usage [--json]      # usage of every account
aswap <tool> switch <n|email>    # switch account
aswap <tool> relogin <n|email>   # sign in again to an expired account
aswap <tool> remove <n|email>    # forget a saved account
```

Example: `aswap codex switch bob@example.com`

## Supported tools

| Tool | `<tool>` | macOS | Linux | Windows |
|---|---|---|---|---|
| Claude Code | `claude` | ✓ | ✓ | ✓ |
| Antigravity | `agy` | ✓ | – | – |
| Codex | `codex` | ✓ | ✓ | ✓ |
| GitHub Copilot | `copilot` | ✓ | ✓ | ✓ |
| Mistral Vibe | `vibe` | ✓ | – | – |
| CodeBuddy | `codebuddy` | ✓ | ✓ | ✓ |
| Kilo Code | `kilo` | ✓ | ✓ | ✓ |
| Clixad | `clixad` | ✓ | ✓ | ✓ |
| Freebuff | `freebuff` | ✓ | – | – |
| SparrowCodes | `sparrowcodes` | ✓ | ✓ | ✓ |
| Omi | `omi` | ✓ | ✓ | ✓ |
| Neuron | `neuron` | ✓ | – | – |
| Kiro | `kiro` | ✓ | ✓ | ✓ |
| Cursor | `cursor` | ✓ | – | – |
| OB-1 | `ob1` | ✓ | ✓ | ✓ |

## Is it safe?

- Saved logins stay on your computer, in your OS's secure store (Keychain, libsecret, Credential Manager) or files only you can read, under `~/.aswap`.
- aswap never logs you out of a tool, saves your current login before every switch, and restores it if anything fails.
- Tokens are only sent to each tool's own servers to read usage. Nothing else leaves your machine.

## License

MIT

## You might also like

<p><a href="https://openstore.cc.cd/more/p32929/allswap/personal/0"><picture><source media="(prefers-color-scheme: dark)" srcset="https://openstore.cc.cd/more/p32929/allswap/personal/0-dark.svg"><img src="https://openstore.cc.cd/more/p32929/allswap/personal/0-light.svg" width="50%" align="top" alt="More apps by p32929 on OpenStore (1)"></picture></a><a href="https://openstore.cc.cd/more/p32929/allswap/personal/1"><picture><source media="(prefers-color-scheme: dark)" srcset="https://openstore.cc.cd/more/p32929/allswap/personal/1-dark.svg"><img src="https://openstore.cc.cd/more/p32929/allswap/personal/1-light.svg" width="50%" align="top" alt="More apps by p32929 on OpenStore (2)"></picture></a><br><a href="https://openstore.cc.cd/more/p32929/allswap/personal/2"><picture><source media="(prefers-color-scheme: dark)" srcset="https://openstore.cc.cd/more/p32929/allswap/personal/2-dark.svg"><img src="https://openstore.cc.cd/more/p32929/allswap/personal/2-light.svg" width="50%" align="top" alt="More apps by p32929 on OpenStore (3)"></picture></a><a href="https://openstore.cc.cd/more/p32929/allswap/personal/3"><picture><source media="(prefers-color-scheme: dark)" srcset="https://openstore.cc.cd/more/p32929/allswap/personal/3-dark.svg"><img src="https://openstore.cc.cd/more/p32929/allswap/personal/3-light.svg" width="50%" align="top" alt="More apps by p32929 on OpenStore (4)"></picture></a></p>

<p><a href="https://p32929.github.io/share/?repo=allswap"><picture><source media="(prefers-color-scheme: dark)" srcset="https://p32929.github.io/readme/footer-share-dark.svg"><img src="https://p32929.github.io/readme/footer-share-light.svg" width="50%" align="top" alt="Share this project with your friends in one click"></picture></a><a href="https://p32929.github.io/support/"><picture><source media="(prefers-color-scheme: dark)" srcset="https://p32929.github.io/readme/footer-support-dark.svg"><img src="https://p32929.github.io/readme/footer-support-light.svg" width="50%" align="top" alt="If you like my work and want to support me, feel free to support"></picture></a><br><a href="https://openstore.cc.cd/add"><picture><source media="(prefers-color-scheme: dark)" srcset="https://p32929.github.io/readme/footer-join-dark.svg"><img src="https://p32929.github.io/readme/footer-join-light.svg" width="100%" align="top" alt="Put your own apps on OpenStore: free, your listing lives in your own repo"></picture></a></p>
