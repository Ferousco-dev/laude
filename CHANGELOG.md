# Changelog

All notable changes to Laude are recorded here in plain words.

## Unreleased

- Fixed auto-DJ repeats and dry queues:
  - Hard-filtered the last `N` played tracks (configurable via `manage_preferences` `set_no_repeat_count`, default `50`) in both track selection and queue refilling instead of using a soft score penalty.
  - Triggered queue refills on track change and on user skips, and logged + auto-restarted the queue monitor if it stops while a mood is active.
  - Expanded search query variety once the initial mood seed queries run out by generating new queries from artists discovered in the mood and the user's favourite artists.
- Fixed remaining `npx -y laude` references in error/help text to `npx -y laude-mcp` (and added a static check in `scripts/check.mjs` so it cannot regress).
- Added `npx -y laude-mcp update` self-update check and switched Claude Desktop registration to `laude-mcp@latest` (v0.1.1).
- Renamed npm package to `laude-mcp` (to comply with npm's package name similarity policy) while keeping both `laude-mcp` and `laude` CLI binaries.
- Full Spotify controller & creative DJ tools:
  - Added `laude_queue_setlist`, `laude_seek`, `laude_set_playback_options` (shuffle, repeat, device transfer), `laude_like_track`, `laude_playlists` (list, play, create, add current track), and `laude_get_taste_profile` (Top Artists, Top Tracks, Recently Played).
  - Expanded Spotify OAuth PKCE scopes to cover library likes, playlist management, top taste, and recently played.
  - Added 60s device caching with stale-device retry in `PlaybackEngine` for snappy Play/Pause/Skip/Seek.
- Continuous DJ & playback controls upgrade:
  - Added user playlist blending (`getUserPlaylists` / `getPlaylistTracks`) so the DJ incorporates tracks from your own mood-matching Spotify playlists alongside Search.
  - Added skip-streak adaptation: skipping 2 tracks in a row rotates the DJ's search seed and refreshes upcoming picks.
  - Added `laude_previous_track` and `laude_queue_track` MCP tools, relative volume adjustments (`delta`) on `laude_set_volume`, and `upcomingTracks` in `laude_get_current_track`.
  - Added direct CLI playback controls (`now`, `mood`, `play`, `queue`, `pause`, `skip`, `prev`, `volume`) for local testing without Claude Desktop.
  - Redesigned local Spotify setup and connected pages with overlapping Spotify and Laude circular logos, strict CSP with nonce, and light focus states.
- npm distribution and Claude Desktop integration:
  - Prepared `laude` for `npx -y laude` execution with clean `files`, `bin`, `exports`, and `prepublishOnly` checks.
  - Added `npx -y laude install` to register Laude in Claude Desktop while preserving all existing MCP servers, creating a backup before edits, and verifying live MCP startup.
  - Added `npx -y laude connect`, `npx -y laude disconnect`, and `npx -y laude status` CLI commands.
  - Added macOS Keychain token persistence (`src/auth/secure-storage.ts`) with automatic fallback to owner-only (`0600`) file storage.
  - Added `ConfigManager` (`~/.config/laude/config.json`) so users can save their Spotify Client ID once without editing Claude Desktop JSON.
  - Added `laude_connect_spotify`, `laude_disconnect_spotify`, `laude_get_connection_status`, `laude_play_music`, `laude_pause_music`, `laude_skip_track`, `laude_set_volume`, and `laude_get_current_track` MCP tools.
  - Extracted light, dark, and horizontal Laude brand logo assets into `assets/` and updated `README.md`.
- Initial MVP scaffold and architecture:
  - Modular TypeScript codebase with `node:sqlite` persistence and versioned migrations.
  - Spotify OAuth 2.0 PKCE authentication with `127.0.0.1` loopback callback and Web API client.
  - Six adaptive music modes (Deep Focus, Beast Mode, Creative Mode, Chill Mode, Sleep Mode, Morning Mode).
  - Local Music Intelligence Engine, proactive Intelligent Queue Engine with deduplication, Transition Engine (with Sleep Mode gradual fade and sleep timer), Context Engine, and Preference Engine.
  - Project rules (`RULE.md`), agent notes (`CLAUDE.md`), check script, git hooks, CI workflow, and automated test suite.
