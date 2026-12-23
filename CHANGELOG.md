# Changelog

What changed in each version of allswap, newest first. Versions come from the git tags; 0.1.0 is the first number in `package.json`, dated the day it was set.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- Vibe: sign in by starting `vibe` (browser sign-in) instead of `vibe --setup`, which only takes an API key.

### Fixed

- Vibe: the browser sign-in token is refreshed, and new tokens are saved first, so the login keeps working.
- Auto mode no longer switches away from an account whose usage can't be read only because the tool needs to refresh its token.
- Docs: an OpenStore footer in the README.

## [0.3.2] - 2026-12-20

### Added

- The dashboard shows an arrow from the account a tool left to the one it switched to, until the next switch.

### Changed

- Accounts are listed A to Z by email in the dashboard, the list, usage and auto mode; slot numbers stay the same.

## [0.3.1] - 2026-12-19

### Added

- A countdown to the next auto check: a live timer in the dashboard header, and "next check in N min" each minute in `aswap auto`.
- The dashboard header shows when usage was last checked.

### Changed

- Auto mode in the dashboard always starts off; `t` turns it on for this session only.
- Only auto mode refreshes usage on its own, 7 minutes after the previous check finishes.

## [0.3.0] - 2026-12-19

### Added

- Sign in again to an expired account: `l` in the dashboard, or `aswap <tool> relogin`.
- `aswap --version` (or `-v`).

### Changed

- The dashboard has a table per tool, one row per account, and shows "–" for a missing limit.
- The dashboard fits narrow terminals: compact cells, limits wrap instead of hiding, shorter header and key hints, and less text overall.
- Percentages show % used by default; `p` switches to % left and is remembered.
- The used (red) part of each bar starts from the left.
- The mouse wheel scrolls only the list, not the terminal, and the selection stays put.

### Fixed

- A signed-out login is never saved over a good one, and expired logins are shown clearly.

## [0.2.0] - 2026-12-19

### Added

- A full-screen dashboard showing the usage left on every saved account, instead of a step-by-step menu.
- Auto mode: switch accounts before a limit is hit (`aswap auto`, or `t` in the dashboard).
- Support for GitHub Copilot CLI, Claude Code, Mistral Vibe (API key and browser sign-in), CodeBuddy, Kilo Code, Clixad, Freebuff, SparrowCodes, Omi, Neuron, Kiro, Cursor and OB-1.
- Every usage limit each tool can return is read, shown in aligned columns with its own reset time; Claude shows its plan name.
- An account that is logged in but not saved yet is saved by itself, so every account shows.
- A check for new versions on npm (once a day), and `u` in the dashboard to update.
- Works on macOS, Linux and Windows.
- Docs: a README with a screenshot, npm and test badges, and a LICENSE.

### Changed

- The npm package is called `allswap` (npm refused `aswap`); both `allswap` and `aswap` work as commands.
- Claude Code works on its own, without cswap.
- Needs Node.js 22.5 or newer.

## [0.1.0] - 2026-12-18

### Added

- First version: an interactive account switcher for agy and Codex.
