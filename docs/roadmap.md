# Laude Roadmap

## Done
- Project foundation: `RULE.md`, `CLAUDE.md`, `CHANGELOG.md`, `README.md` with light/dark brand logos, git hooks, check script, CI workflow.
- npm distribution & Claude Desktop integration (`feat/mvp-setup`):
  - `npx -y laude` CLI (`serve`, `install`, `connect`, `disconnect`, `status`)
  - Safe Claude Desktop config installer (preserves existing MCP servers, backs up existing config, verifies live MCP startup)
  - macOS Keychain credential storage with `0600` file fallback and local `ConfigManager`
  - MCP connection tools (`laude_connect_spotify`, `laude_disconnect_spotify`, `laude_get_connection_status`)
  - MCP playback tools (`laude_play_music`, `laude_pause_music`, `laude_skip_track`, `laude_set_volume`, `laude_get_current_track`)
- Core local engines:
  - SQLite persistence (`node:sqlite` + versioned migrations) and Preference Engine
  - Spotify OAuth PKCE flow (`127.0.0.1` loopback) and Web API Playback Engine
  - Dynamic Claude-driven vibe context, Music Intelligence Engine (with hard no-repeat history filter and artist-based query expansion), proactive Queue Engine (refill on track change, skip, and monitor auto-restart), and Transition Engine (with Sleep Mode fade and timer)

## Now
- Connect a real Spotify Developer app (`npx -y laude connect --client-id ...`) and test live playback inside Claude Desktop.
- Publish `laude` to npm once live Spotify testing is complete.

## Next
- Claude Code session hooks and approved project-activity context signals.
- User-defined schedules and daily routines (for example automatic Morning Mode or wind-down).
- Playlist creation and mood-mix saving commands.
- Native macOS menu bar companion app.
- Additional music provider support (Apple Music, YouTube Music).
