# aswap

**All swap: one account switcher and usage dashboard for all the popular AI coding CLIs.**

![aswap dashboard](docs/screenshots/dashboard.png)

Keep several logins for Claude Code, Codex, Copilot, Kiro, Cursor and more. See what is left on each one, switch with one key, and let auto mode move you to the next account before you hit a limit. Plain Node.js, zero npm dependencies.

## Features

- **One dashboard for every tool.** Each tool and account in one list, with a usage bar per limit (green = left, red = used) and when it resets.
- **Switching.** Select an account and press enter. The outgoing login is saved first, the new one is written and verified, and a failed switch puts the previous login back.
- **Adding accounts is automatic.** Press `a` on a tool: aswap saves your current login, runs the CLI's own login command, and saves the new account. You just sign in in the browser.
- **Auto mode.** Switches accounts for you, per tool, before a limit is hit (rules below).
- **Desktop notifications** for automatic switches (macOS, Linux, Windows), asked once and opt-in.
- **Update check.** Once a day aswap checks npm in the background. When a newer version exists the header shows `update <ver> available · u`.
- **Scripting.** Every action is also a plain command, and `usage --json` gives machine-readable output.

![adding an account](docs/screenshots/add-account.png)

## Supported tools

| Tool | aswap name | macOS | Linux | Windows |
|---|---|---|---|---|
| Claude Code (via [cswap](https://pypi.org/project/claude-swap/)) | `claude` | yes | untested | untested |
| Antigravity | `agy` | yes | not yet | not yet |
| Codex | `codex` | yes | untested | untested |
| GitHub Copilot | `copilot` | yes | untested | untested |
| Mistral Vibe | `vibe` | yes | not yet | not yet |
| CodeBuddy | `codebuddy` | yes | untested | untested |
| Kilo Code | `kilo` | yes (1) | untested | untested |
| Clixad | `clixad` | yes | untested | untested |
| Freebuff | `freebuff` | yes (1) | not yet | not yet |
| SparrowCodes | `sparrowcodes` | yes | untested | untested |
| Omi | `omi` | yes | untested | untested |
| Neuron | `neuron` | yes (1) | not yet | not yet |
| Kiro | `kiro` | yes | untested | untested |
| Cursor | `cursor` | yes (1) | not yet | not yet |
| OB-1 | `ob1` | yes (1) | untested | untested |

- "yes" = used with a real login on that OS. (1) = written from the tool's own files and docs, not yet tried with a second real login.
- "untested" = implemented from the tool's own paths and docs, never run on that OS yet. "not yet" = the login lives in the OS keychain in a way aswap does not map yet; the tool still appears in the dashboard with "not supported on this OS yet".
- **Claude Code** needs [claude-swap](https://pypi.org/project/claude-swap/) (`cswap`): `uv tool install claude-swap` or `pipx install claude-swap`. aswap calls it and never touches Claude Code's credentials itself. Without it the group shows "cswap not installed: uv tool install claude-swap (or pipx install claude-swap)".

## Install

```sh
npm i -g aswap
```

Needs Node.js 22.5 or newer. Then run `aswap`.

| OS | Where aswap keeps its own saved logins |
|---|---|
| macOS | Keychain (service `aswap`). The first read of some tools' items can show a one-time "Always Allow" prompt. |
| Linux | libsecret through `secret-tool` if it is installed and a secret service is running; otherwise 0600 files under `~/.aswap`. |
| Windows | Credential Manager (through PowerShell); otherwise files under `~/.aswap`, restricted to your user. Windows Terminal is recommended. |

## Usage

### The dashboard

```sh
aswap
```

| Key | Action |
|---|---|
| `↑` `↓` | move (wraps around; skips group headers) |
| `enter` | switch to the selected account (or add one on a `+ add account` row) |
| `a` | add an account to the selected tool |
| `d` | remove the selected saved account (asks first; your live login is not touched) |
| `t` | turn auto mode on or off |
| `r` | refresh usage |
| `k` | close the selected tool's running processes (asks first) |
| `u` | update aswap (only shown when an update is available) |
| `q` | quit |

The header shows `AUTO ON` or `AUTO OFF`. If `aswap auto` is running in a terminal it shows `AUTO ON (running in terminal)`.

### Auto mode

Auto mode manages every tool that has **two or more saved accounts**, each tool on its own. It checks **every 7 minutes**: it refreshes usage, then decides per tool. Tools with fewer than two accounts are left alone.

For each account, "used" is its most-used limit (e.g. the 5-hour or weekly window, whichever is fuller), and its reset time is that limit's reset.

![aswap auto](docs/screenshots/auto.png)

The rules, in order of priority:

1. **Hard limit (95%).** If the current account has used 95% or more, switch immediately to the best candidate. This ignores the 45-minute rule.
2. **Use it before you lose it.** Among accounts under 95%, prefer the one that **resets soonest**: its unused quota would be wasted first. The big, slow-reset account is the reserve. Example: A is small and resets every 5 hours, B is big and resets weekly. Use A to 95%, move to B, and when A resets (and it has been 45 minutes) go back to A. Neither quota is wasted.
3. **Levels for similar accounts.** If accounts reset within about an hour of each other (or none has a known reset), aswap balances them at 50%, then 75%, then 95% used: stay on the current account until it reaches the level, then move to the least-used one. When all of them have reached the level, move to the next level. Starting at 0 and 0: A to 50, B to 50, A to 75, B to 75, A to 95, B to 95.
4. **No flip-flopping.** Apart from the hard limit, aswap only switches if the last switch for that tool was at least **45 minutes** ago.
5. **Unknown usage.** An account with no usable numbers (error, nothing reported, never checked) is not skipped. It ranks after known accounts; when it is the next pick, aswap switches to it and keeps it for 7 minutes. If its numbers still have not come back, aswap moves on to the next account (round-robin, so it never bounces between two unknown accounts forever). If the current account itself has been unknown for 7+ minutes, aswap moves to the next one.
6. **Everything at 95% or more.** Stay put and wait for the first reset.
7. **The tool is running.** aswap switches anyway and tells you: "Codex switched to bob@example.com — restart Codex to use it".

Tools that report only text (such as a balance) and no percentages are skipped.

#### Commands

| Command | What it does |
|---|---|
| `aswap auto` | Run auto mode in the foreground. One log line per check and switch (time, tool, account, reason). `Ctrl+C` stops it. |
| `aswap auto --dry-run` | One pass that only **prints** what it would do. Nothing is switched and no state is saved. |
| `t` in the dashboard | Turn auto mode on or off. While the dashboard is open and auto is on, it runs the same engine in-process and shows switches on the status line. |

Only one engine runs at a time (a lock file with the process id; a dead process's lock is ignored). If `aswap auto` holds it, the dashboard shows `AUTO ON (running in terminal)` and does not run its own loop.

The first time auto mode is turned on, aswap asks once: "Show a desktop notification for each automatic switch? [y/N]" and remembers the answer.

Files (all under `~/.aswap/`):

| File | Content |
|---|---|
| `settings.json` | `{ "auto": true/false, "notify": true/false/null }` |
| `auto-state.json` | per tool: time of the last switch, how long the current account has been unknown, balance level |
| `auto.log` | the same lines `aswap auto` prints (no secrets) |
| `auto.lock` | process id of the running engine |
| `update.json` | the update check cache |

### Scripting commands

```sh
aswap <cli> add                       # run the CLI's own login and save the account
aswap <cli> list                      # saved accounts, * = live
aswap <cli> status                    # who is logged in, is the slot backup current
aswap <cli> usage [--json]            # usage for all saved accounts
aswap <cli> switch <n|email>          # switch to a slot number or an email
aswap <cli> remove <n|email>          # forget a saved account (live login untouched)
```

`<cli>` is a name from the table above. Examples:

```sh
aswap codex list
aswap codex switch bob@example.com
aswap claude usage --json
aswap kiro add
```

When a newer version is known, commands print one dim line on stderr (never with `--json`).

## How it works and safety

- **Where things are.** Saved accounts are listed in `~/.aswap/<cli>/accounts.json`. Their credentials are in the OS secret store (or 0600 files, see Install). Nothing else is kept. Usage numbers are cached in `~/.aswap/<cli>/usage.json` (no secrets).
- **The CLIs' own logins are never logged out.** `logout` can revoke a token on the server, so aswap never runs it. Adding an account makes the CLI forget its login locally, runs its login, and saves the result.
- **Nothing is lost.** The current login is saved before every add and switch. A failed add or switch restores the previous login, and a switch is verified by reading the login back.
- **Tokens only go to each tool's own servers**, to read usage (the same calls the tool itself makes). Nothing is sent anywhere else. Secrets are never printed or logged, and are passed to the OS tools by stdin, never on the command line. The update check only asks the npm registry for the latest version of `aswap`.
- **Claude Code** goes entirely through `cswap`; aswap keeps no copy of those logins.
- **Closing a running tool** (`k`) sends a normal terminate signal first and a kill only if needed. On Windows it ends the process immediately.

## Troubleshooting

- **macOS asks for Keychain access.** Choose "Always Allow". Some tools own their Keychain item, so the first read by aswap shows one prompt.
- **A tool was running during a switch.** It may keep the old login in memory or write it back. Restart the tool after switching (auto mode tells you when it switched a running tool).
- **`usage ?` or `(old, 12m ago)`.** The last usage check failed (timeout, expired token, offline, or the tool reports no numbers), so the last known numbers are shown with their age. `usage n/a` means that tool has no usage information. Press `r` to retry.
- **Copilot numbers look stale.** Copilot keeps its token private, so aswap reads the user-info cache that Copilot writes itself. It is only as fresh as the last time Copilot ran as that user.
- **Vibe says "sign-in token expired".** Its short-lived token is refreshed only by a running Vibe; open it once.
- **"not supported on this OS yet".** That tool's login lives somewhere aswap cannot read on this OS yet.
- **`cswap not installed`.** Install it with `uv tool install claude-swap` or `pipx install claude-swap`.

## Development

```sh
npm test
```

Tests run with the built-in `node:test` runner and need no CLI, login or keychain. GitHub Actions runs them on macOS, Linux and Windows with Node 22 and 24 (`.github/workflows/test.yml`).

**Adding a tool = one file in `src/providers/`** that says where the login lives (keychain items and/or files), how to read the account's email, an optional `usage()` that returns `[{ label, percentLeft, resetsAt }]`, and how to detect the running process. Add it to the `providers` map in `src/cli.js`. Providers that only work on some systems set `platforms`; providers that keep their own account list (like Claude Code via cswap) use the `external` hooks.

## License

MIT. Copyright (c) 2026 p32929. See [LICENSE](LICENSE).
