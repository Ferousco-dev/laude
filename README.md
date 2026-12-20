<p align="center">
  <picture>
    <!-- <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.png"> -->
    <img src="assets/logo-horizontal.png" alt="Laude" width="320">
  </picture>
</p>

<p align="center">
  <img alt="npm" src="https://img.shields.io/badge/npx-laude--mcp-C96442?style=for-the-badge">
</p>

<p align="center">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Node.js 22+" src="https://img.shields.io/badge/Node.js-22.5+-339933?logo=node.js&logoColor=white">
  <img alt="MCP" src="https://img.shields.io/badge/MCP-Claude_Desktop-C96442">
  <img alt="Spotify Web API" src="https://img.shields.io/badge/Spotify-PKCE_OAuth-1DB954?logo=spotify&logoColor=white">
  <img alt="MIT License" src="https://img.shields.io/badge/License-MIT-2A2724">
</p>

<p align="center"><b>An adaptive music companion for developers, right inside Claude Desktop.</b></p>

Laude connects Claude Desktop to Spotify over MCP. Tell Claude what you are working on or how you feel, and Laude picks the music, keeps your queue full ahead of time, and handles volume transitions locally without extra AI calls.

## Quick start

```bash
npx -y laude-mcp install
npx -y laude-mcp connect
```

Quit and reopen **Claude Desktop**. Your existing MCP servers stay untouched (Laude backs up your config before adding itself).

To get a free Spotify Client ID:
1. Open [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) and create an app.
2. Add `http://127.0.0.1:43821/callback` as a Redirect URI.
3. Copy the **Client ID** (no Client Secret is needed; Laude uses OAuth PKCE).

Once connected, talk to Claude normally:
- "I'm entering deep focus."
- "Play something energetic."
- "Give me some aggressive rap."
- "I'm done working. Help me relax."
- "I'm going to sleep, set a 30 minute timer."

## Commands

| Command | What it does |
|---|---|
| `npx -y laude-mcp install` | Registers Laude in Claude Desktop and checks startup |
| `npx -y laude-mcp connect` | Connects your Spotify account via PKCE OAuth |
| `npx -y laude-mcp disconnect` | Removes saved Spotify tokens from Keychain and disk |
| `npx -y laude-mcp status` | Shows Claude Desktop install and Spotify connection status |
| `npx -y laude-mcp update` | Checks npm for updates and keeps Claude Desktop on latest |
| `npx -y laude-mcp` | Runs the MCP server over stdio (used by Claude Desktop) |

## MCP tools

- **Connection**: `laude_connect_spotify`, `laude_disconnect_spotify`, `laude_get_connection_status`
- **Playback**: `laude_play_music`, `laude_pause_music`, `laude_skip_track`, `laude_previous_track`, `laude_seek`, `laude_set_volume`, `laude_set_playback_options`, `laude_get_current_track`
- **Creative DJ & Library**: `laude_set_mood`, `laude_queue_track`, `laude_queue_setlist`, `laude_like_track`, `laude_playlists`, `laude_get_taste_profile`, `manage_queue`, `manage_preferences`, `list_devices`, `list_modes`

## How it's built

One local-first TypeScript package. Zero native addons: uses Node's built-in `node:sqlite`, `fetch`, and `crypto`. Spotify tokens are stored in **macOS Keychain** on macOS, with an owner-only (`0600`) file fallback on other platforms.

```text
src/
├── auth/       macOS Keychain and owner-only credential storage
├── cli/        npx entry point, Claude Desktop installer, status & connect
├── config/     platform paths, config manager, env loading, stderr logger
├── db/         node:sqlite connection and versioned migrations
├── engines/    modes, context, music intelligence, playback, queue, transitions
├── mcp/        MCP server and tool modules (spotify-auth, playback)
└── spotify/    PKCE OAuth loopback flow and Spotify Web API client
```

## Contributing

1. Read **[RULE.md](RULE.md)**.
2. Create a branch named after the problem: `git switch -c fix/queue-dedup`.
3. Commit short and sharp: `fix: prevent duplicate queue entries`.
4. Push and open a pull request. Never push to `main`.

The hooks and CI check types, secrets, and code rules before every push.

## Docs

| | |
|---|---|
| [RULE.md](RULE.md) | Project rules (start here) |
| [CHANGELOG.md](CHANGELOG.md) | What changed, and when |
| [docs/roadmap.md](docs/roadmap.md) | What is done, now, and next |
| [CLAUDE.md](CLAUDE.md) | Short map and commands for coding agents |
