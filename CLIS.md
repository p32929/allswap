# aswap — supported CLIs

- [x] Claude Code (`claude`) — macOS / Linux / Windows: ✓ / untested / untested (Keychain item or ~/.claude/.credentials.json; ~/.claude.json oauthAccount)
- [x] Antigravity (`agy`) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (go-keyring items)
- [x] Codex (`codex`) — macOS / Linux / Windows: ✓ / yes / yes (~/.codex/auth.json)
- [x] GitHub Copilot (`copilot`) — macOS / Linux / Windows: ✓ / yes / yes (config file; usage cache path guessed)
- [ ] opencode (`opencode`) — skipped for now: not logged in (logins live in opencode.db; revisit if needed)
- [x] Mistral Vibe (`vibe-acp`) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (python keyring)
- [x] CodeBuddy (`codebuddy`) — macOS / Linux / Windows: ✓ / yes / yes (paths from CodeBuddy source)
- [x] Kilo Code (`kilo`) — macOS / Linux / Windows: ✓ / yes / yes
- [ ] HeartCode (`heartcode`) — not needed (user)
- [x] Clixad (`clixad-pow`) — macOS / Linux / Windows: ✓ / yes / yes
- [x] Freebuff (`freebuff`) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (token in keychain)
- [x] SparrowCodes (`sparrowcodes`) — macOS / Linux / Windows: ✓ / yes / yes (via its CLI)
- [x] Omi (`omi`) — macOS / Linux / Windows: ✓ / yes / yes
- [x] Neuron (`neuron`) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (keychain item)
- [x] Kiro (`kiro-cli`) — macOS / Linux / Windows: ✓ / yes / yes (%LOCALAPPDATA% / XDG data dir)
- [x] Cursor (`cursor-agent`) — macOS / Linux / Windows: ✓ / macOS-only / macOS-only (keychain tokens)
- [x] OB-1 (`ob1`) — macOS / Linux / Windows: ✓ / yes / yes

OS support: ✓ = verified on a real login, yes = implemented from the CLI's own paths/docs but never run there, macOS-only = shows in the dashboard as "not supported on this OS yet".
On Windows, closing a running tool ends it immediately (no graceful SIGTERM). Own login backups use the OS secret store (Keychain / libsecret / Credential Manager) with a 0600 file fallback.
