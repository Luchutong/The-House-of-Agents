# The House of Agents (v2 — Offline-First Pruned Base)

An unofficial, offline-first derivative based on the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) source code (`28682803`). This project is **not affiliated with, endorsed by, or maintained by T3 Tools, Inc.**

## Architecture & Scope

- **Preserved Core Local Engine**:
  - Full `OrchestrationV2` runtime (`Orchestrator`, `ProviderCommitBatch`, `ThreadLiveEventCoalescer`, `LiveStreamBudget`, `ProviderSessionManager`, `ProviderRuntimeRecoveryService`, `ThreadForkService`, `ContextHandoffService`)
  - Worker-backed SQLite persistence (`WAL` + `synchronous=NORMAL` + dedicated reader/writer workers)
  - Complete AI provider support (`Claude Code`, `Codex`, `Cursor`, `OpenCode`, `Pi`, `Kiro`, `Fx`, `Muse`, `ACP`, `ACP Registry`, `Antigravity`)
  - Native `/btw` Side Chat (`useSideChat` + native `forkSession` / `thread/fork`)
  - Local terminal, local file browser, local Git diff & checkpoints, local Preview, local MCP gateway, Workflows, and Windows + WSL2 Electron desktop shell
- **Pruned Online / Cloud / Non-Core Subsystems**:
  - Removed Cloud Relay / Managed Tunnels / Enrollment (`infra/*`, `cloud`, `relay`)
  - Removed Clerk authentication / passkeys (`@clerk/*`, `electron-webauthn`)
  - Removed cross-machine Peer Linking, Tailscale, and SSH remote environments (`packages/tailscale`, `packages/ssh`, `peer`)
  - Removed Guest Share, Telemetry / Analytics, Feedback upload, Managed Policy remote fetches, and Auto-Updater (`electron-updater`)
  - Removed Mobile, Marketing, Docs, Evals, GitHub/GitLab/etc. PR & Source Control integrations, Jira/Linear Issue Trackers, Device Simulators, Voice/Speech (`audio-cpp`, `apple-speech`), and 1Password integration
- **Legacy Archive**:
  - Previous v0.1 codebase is permanently frozen on branch `archive/v0.1-legacy` and tag `v0.1-frozen`.

## Development

```bash
pnpm install
pnpm run build
```

## License

MIT License — see [LICENSE](./LICENSE) (retaining original copyright notice `Copyright (c) 2026 T3 Tools Inc.`).
