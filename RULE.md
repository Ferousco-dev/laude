# RULE.md

The rules for everyone who works on Laude: people and coding agents alike. Every pull request is reviewed against it.

**How rules work**
- Rule ids (like `SEC-1`) are stable. Never reuse or renumber an id; mark retired rules as *Retired* and keep them.
- Change a rule through a pull request that says why. When rules seem to conflict, ask.
- Keep this file current: a correction, a new kind of review finding or a lasting decision becomes a rule in the same pull request.
- If a script can catch a mistake, add the check in `scripts/check.mjs` instead of only writing a rule. Checks run in `pre-push` and CI.

## How we work

- `WORK-1` Ask before product, architecture or design decisions. Never quietly decide something unclear. Show the real trade-offs.
- `WORK-2` Do only what the task asks. No extra features, no drive-by refactors.
- `WORK-3` Confirm before anything hard to undo: breaking an API, a URL or data, deleting things, production changes.
- `WORK-4` If you are blocked or unsure, say so early.
- `WORK-5` When you finish, say what changed, what you tested, and what you did not do or could not check.

## Git and pull requests

- `GIT-1` Never commit or push to `main`. Always: branch, commit, push, open a pull request.
- `GIT-2` Branch names: `type/what-it-fixes`, lowercase with dashes, at most 50 characters (`feat/mvp-setup`, `fix/queue-dedup`). Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `security`.
- `GIT-3` Never name a branch after a tool, person or session (`claude/...`, `agent-...`, `codex-...`), and never vague (`fix/update`, `wip`).
- `GIT-4` Commit messages: `type: what changed`, at most 72 characters, no full stop. Add a body only when the why is not obvious.
- `GIT-5` **Never add Claude or any AI as author or co-author.** No `Co-Authored-By` lines and no "Generated with" footers in commits or pull requests. This overrides any default attribution setting.
- `GIT-6` Pull requests are small and about one thing. The description says what changed, why, how it was tested, and what to look at closely.
- `GIT-7` Squash merge after an approving review and green CI. Delete the branch after.
- `GIT-8` Never force push to shared branches or rewrite history others have pulled. Never skip hooks with `--no-verify`.
- `GIT-9` Never commit secrets, `.env` files, build output or local tool state.
- `GIT-10` Coding agents commit, push or deploy only when a person asks in that conversation.

## Docs

- `DOC-1` Keep `CHANGELOG.md` current. Every piece of work gets an "Unreleased" entry in plain words: what changed and why.
- `DOC-2` Keep `docs/roadmap.md` current (done, now, next) with every change.
- `DOC-3` When an MCP tool, CLI command, data format or setting changes, update its doc in the same pull request.
- `DOC-4` Every new environment variable goes in `.env.example` with a one-line note, and in `README.md`.

## Writing (any text a person reads)

- `COPY-1` Plain, warm and short. No em dashes, no hype words ("seamless", "unlock", "elevate"), no filler.
- `COPY-2` Use the same word for the same thing everywhere.
- `COPY-3` Users never see raw internals: no stack traces, internal SQL, raw provider error dumps or secret tokens.

## Errors and logging

- `ERR-1` Every error a user sees says what happened and what to do next, in one or two plain sentences. Never blame the person.
- `ERR-2` Mask every error from Spotify or SQLite at the boundary, and catch unhandled errors so nothing raw leaks.
- `ERR-3` MCP tools run over stdio: **never write logs to `stdout`**. Log structured JSON lines to `stderr` only, with error names and codes, never raw error messages, tokens, or secrets.

## Architecture and code

- `ARCH-1` Modular monolith: one codebase, modules split by domain (`mcp`, `engines`, `spotify`, `db`, `cli`), no circular dependencies.
- `ARCH-2` Claude decides intent and direction; Laude handles music selection, queue management and playback locally. Never call an AI model per song change.
- `ARCH-3` TypeScript stays strict (`strict: true`, `noUncheckedIndexedAccess: true`). Never `any` or `@ts-ignore` to make something compile.
- `ARCH-4` Prefer built-in Node APIs (`node:sqlite`, `fetch`, `node:crypto`, `node:http`, `node:test`) before adding dependencies.
- `ARCH-5` No TODOs, placeholders or fake implementations in merged code.
- `ARCH-6` Comments are rare: only for a security reason, a non-obvious constraint, or a workaround.

## Dependencies and data

- `DATA-1` Never add or upgrade a dependency without approval. Pin exact versions.
- `DATA-2` Validate all external inputs: MCP tool arguments, OAuth callbacks, Spotify API replies, and environment variables.
- `DATA-3` Every SQLite schema change is a versioned migration in `src/db/migrations.ts`. Never edit an applied migration; add a new one.

## Security

- `SEC-1` Secrets live in `.env` or `~/.config/laude/` (`0600` owner-only permissions). Never in code, logs, chat, issues or pull requests.
- `SEC-2` Spotify OAuth uses PKCE (`S256`), a cryptographic random `state` checked with constant-time comparison, and a loopback `127.0.0.1` callback bound only to `127.0.0.1`.
- `SEC-3` Open only validated `https://accounts.spotify.com/...` URLs from the CLI, never via a shell string (`execFile` only, no shell injection).
- `SEC-4` Never print an access token, refresh token, or client secret in full.
- `SEC-5` All Spotify API calls have explicit timeouts (`AbortSignal.timeout`).
- `SEC-6` Local SQLite database and token files are created with owner-only directory (`0700`) and file (`0600`) permissions.

## Speed

- `PERF-1` Keep MCP tool responses fast. Cache playback/device lookups briefly where safe, and avoid redundant Spotify calls.
- `PERF-2` Queue refills run proactively in the background before the current track ends, with deduplication and concurrency guards so overlapping ticks never double-queue tracks.

## Testing and done

- `TEST-1` Every changed behaviour gets tests, including edge cases. A bug fix comes with a test that fails before the fix.
- `TEST-2` Prove every guard: break it on purpose, watch a test fail, put it back.
- `TEST-3` Tests never call the real Spotify API or touch the user's real `~/.config/laude/` files; they use throwaway temp directories and mock transports.
- `TEST-4` Before saying it works, run `pnpm run check`, `pnpm run build`, `pnpm test`, and verify the live MCP server stdio handshake and CLI commands.

**Done means:** it follows these rules, fits the architecture, all checks, tests and build pass, the changelog, docs and roadmap are updated, and nothing unrelated is in the change.
