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

With auto mode on, usage is refreshed 90 seconds after each check finishes and the header counts down to the next check (`next check 1:12`); press `r` to refresh any time. Bars show what's **left** (green) and **used** (red), plus when each limit resets (`↻`). Numbers show **% used** by default; press `p` to switch to % left (aswap remembers your choice).

## Auto mode

Only one aswap runs at a time: while the dashboard or `aswap auto` is open, a second one says so and exits.

Press `t` in the dashboard, or run it in a terminal:

```sh
aswap auto             # keep switching automatically; prints "next check in N min" each minute (Ctrl+C to stop)
aswap auto --dry-run   # only show what it would do
```

Every 90 seconds (counted from the end of the previous check), for each tool with 2+ accounts:

- **Accounts never run out.** It leaves an account before its limit: at **85% used** for short windows (5-hour, daily) and **90%** for weekly/monthly ones, and earlier when its pace says it would get there within ~10 minutes.
- It uses the account that **resets soonest** first, so no quota goes to waste, unless that account is almost full and another has far more room.
- Accounts that reset at about the same time are used evenly: 50%, then 75%, then each up to its limit.
- At least **45 minutes** between normal switches (leaving an account about to run out never waits).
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
