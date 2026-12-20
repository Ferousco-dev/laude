# Laude agent notes

Short on purpose (under 60 lines). Rules live in `RULE.md`; read it first.

## Commands
- Build: `pnpm run build`
- Test: `pnpm test`
- Checks (types, secrets, banned patterns): `pnpm run check`
- Install into Claude Desktop: `node dist/cli/index.js install`
- Connect Spotify: `node dist/cli/index.js connect`
- Run MCP server (stdio): `node dist/cli/index.js serve`

## Map of the code
- `src/auth/` macOS Keychain + owner-only (`0600`) credential storage
- `src/cli/` `npx -y laude` CLI (`serve`, `install`, `connect`, `disconnect`, `status`)
- `src/config/` platform paths, config manager, env loading, `stderr` JSON logger
- `src/db/` `node:sqlite` connection and versioned migrations
- `src/engines/` modes, context, preference, music intelligence, playback, queue, transition engines
- `src/mcp/` MCP server + `tools/spotify-auth.ts` + `tools/playback.ts`
- `src/spotify/` PKCE OAuth loopback flow and Spotify Web API client
- `scripts/check.mjs` static checks (types, secrets, banned patterns)
- `tests/` `node:test` unit, security, concurrency, installer, and MCP tests

## Every task
look first -> build -> test -> break each new guard once to prove the test -> check it live -> update docs, changelog and roadmap -> report what ran and what didn't.

## Roadmap
Kept in `docs/roadmap.md` (done / now / next). Update it with every change.

## Traps
- MCP uses `stdout` for JSON-RPC. Never `console.log` in server code; log to `stderr` only.
- Spotify deprecated `/v1/recommendations` and `/v1/audio-features` for new apps. Use Search + user library + curated seeds.
- Spotify OAuth requires `http://127.0.0.1:<port>/callback` (not `localhost`).
- Never touch the user's real Keychain or real `claude_desktop_config.json` in tests.

## Never
- Secrets in code, logs or chat. Commits to `main`. AI authors or "Generated with" lines.
