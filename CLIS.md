# aswap — supported CLIs

- [x] Claude Code (`claude`, via cswap) — macOS / Linux / Windows: ✓ / untested / untested (cswap supports all three)
- [x] Antigravity (`agy`) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (go-keyring items)
- [x] Codex (`codex`) — macOS / Linux / Windows: ✓ / untested / untested (~/.codex/auth.json)
- [x] GitHub Copilot (`copilot`) — macOS / Linux / Windows: ✓ / untested / untested (config file; usage cache path guessed)
- [ ] opencode (`opencode`) — skipped for now: not logged in (logins live in opencode.db; revisit if needed)
- [x] Mistral Vibe (`vibe-acp`) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (python keyring)
- [x] CodeBuddy (`codebuddy`) — macOS / Linux / Windows: ✓ / untested / untested (paths from CodeBuddy source)
- [x] Kilo Code (`kilo`) (untested with a real login) — macOS / Linux / Windows: ✓ / untested / untested
- [ ] HeartCode (`heartcode`) — not needed (user)
- [x] Clixad (`clixad-pow`) — macOS / Linux / Windows: ✓ / untested / untested
- [x] Freebuff (`freebuff`) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (token in keychain)
- [x] SparrowCodes (`sparrowcodes`) — macOS / Linux / Windows: ✓ / untested / untested (via its CLI)
- [x] Omi (`omi`) — macOS / Linux / Windows: ✓ / untested / untested
- [x] Neuron (`neuron`) (untested with a real login) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (keychain item)
- [x] Kiro (`kiro-cli`) (token refresh untested) — macOS / Linux / Windows: ✓ / untested / untested (%LOCALAPPDATA% / XDG data dir)
- [x] Cursor (`cursor-agent`) (untested with a real login) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (keychain tokens)
- [x] OB-1 (`ob1`) (untested with a real login) — macOS / Linux / Windows: ✓ / untested / untested

OS support: ✓ = verified on a real login, untested = implemented from the CLI's own paths/docs but never run there, macOS-only = shows in the dashboard as "not supported on this OS yet".
On Windows, closing a running tool ends it immediately (no graceful SIGTERM). Own login backups use the OS secret store (Keychain / libsecret / Credential Manager) with a 0600 file fallback.
