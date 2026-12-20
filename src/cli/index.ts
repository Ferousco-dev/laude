#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { startStdioMcpServer } from "../mcp/server.js";
import { createLaudeRuntime } from "../runtime.js";
import { openSpotifyUrl } from "../spotify/oauth.js";
import { LaudeError } from "../spotify/types.js";
import {
  checkClaudeDesktopInstallation,
  installForClaudeDesktop,
  verifyMcpServerStartup
} from "./install.js";
import { checkForUpdate, getCurrentVersion } from "./update.js";

function printHelp(): void {
  process.stdout.write(
    [
      "Laude - Adaptive music companion for developers (Claude Desktop MCP + Spotify)",
      "",
      "Usage:",
      "  npx -y laude-mcp                      Start the MCP server over stdio (used by Claude Desktop)",
      "  npx -y laude-mcp install              Register Laude in Claude Desktop (keeps existing MCP servers)",
      "  npx -y laude-mcp connect              Sign in to Spotify with PKCE OAuth",
      "  npx -y laude-mcp disconnect           Remove stored Spotify credentials",
      "  npx -y laude-mcp status               Check Claude Desktop installation and Spotify connection",
      "  npx -y laude-mcp update               Check npm for updates and point Claude Desktop to latest",
      "  npx -y laude-mcp now                  Show current track, device, volume, and upcoming queue",
      "  npx -y laude-mcp mood <vibe>          Switch to any freeform vibe or activity",
      "  npx -y laude-mcp play [query]         Resume playback or search and play a track/vibe",
      "  npx -y laude-mcp queue <query>        Add a track to the queue without interrupting playback",
      "  npx -y laude-mcp pause                Pause Spotify playback",
      "  npx -y laude-mcp skip                 Skip to the next track",
      "  npx -y laude-mcp prev                 Go back to the previous track",
      "  npx -y laude-mcp volume <0-100|+n|-n> Set exact volume or adjust relatively",
      "  npx -y laude-mcp help                 Show this help message",
      "",
      "Options:",
      "  --client-id <id>                  Save your Spotify Developer App Client ID locally",
      ""
    ].join("\n")
  );
}

function readFlagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] && !args[0].startsWith("-") ? args[0] : "serve";
  const clientIdFlag = readFlagValue(args, "--client-id");

  if (command === "help" || args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }

  const runtime = createLaudeRuntime();

  const cleanup = () => {
    runtime.shutdown();
  };
  process.on("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });

  if (command === "install") {
    const result = installForClaudeDesktop({
      dataDir: runtime.config.dataDir,
      spotifyClientId: clientIdFlag
    });

    const cliEntry = fileURLToPath(import.meta.url);
    const verification = await verifyMcpServerStartup(cliEntry, runtime.config.dataDir);

    process.stdout.write(`Laude registered in Claude Desktop.\n`);
    process.stdout.write(`  Config: ${result.configPath}\n`);
    if (result.backupPath) {
      process.stdout.write(`  Backup: ${result.backupPath}\n`);
    }
    if (result.preservedServers.length > 0) {
      process.stdout.write(`  Preserved MCP servers: ${result.preservedServers.join(", ")}\n`);
    }
    if (result.clientIdSaved) {
      process.stdout.write(`  Spotify Client ID saved to ${runtime.configManager.configPath}\n`);
    }
    if (verification.ok) {
      process.stdout.write(`  Startup check: passed (${verification.toolCount} MCP tools ready)\n`);
    } else {
      process.stdout.write(`  Startup check: warning (${verification.error ?? "unknown error"})\n`);
    }

    process.stdout.write(
      [
        "",
        "Next steps:",
        "  1. Quit and reopen Claude Desktop so it loads Laude.",
        "  2. Connect Spotify by running 'npx -y laude-mcp connect' or asking Claude to connect Spotify.",
        ""
      ].join("\n")
    );
    cleanup();
    return;
  }

  if (command === "connect" || command === "auth") {
    if (clientIdFlag) {
      runtime.configManager.update({ spotifyClientId: clientIdFlag });
      runtime.auth.setClientId(clientIdFlag);
    }

    if (!runtime.auth.getClientId()) {
      process.stdout.write("Starting local Spotify setup page on 127.0.0.1...\n");
      await runtime.auth.runGuidedSetupAndAuth({
        onClientIdSaved: (clientId) => {
          runtime.configManager.update({ spotifyClientId: clientId });
          runtime.auth.setClientId(clientId);
        },
        onSetupUrl: (setupUrl, redirectUri) => {
          process.stdout.write(`\nOpen this local setup link in your browser:\n${setupUrl}\n`);
          process.stdout.write(`Redirect URI to add in Spotify Dashboard:\n${redirectUri}\n\n`);
          openSpotifyUrl(setupUrl);
        }
      });
      process.stdout.write(
        `Connected to Spotify (stored via ${runtime.credentials.backend}). You can now use Laude inside Claude Desktop.\n`
      );
      cleanup();
      return;
    }

    process.stdout.write("Starting local Spotify sign-in callback on 127.0.0.1...\n");
    await runtime.auth.runInteractiveAuth((url, redirectUri) => {
      process.stdout.write(`Callback URI: ${redirectUri}\n`);
      process.stdout.write(`\nIf your browser does not open automatically, visit:\n${url}\n\n`);
      openSpotifyUrl(url);
    });
    process.stdout.write(
      `Connected to Spotify (stored via ${runtime.credentials.backend}). You can now use Laude inside Claude Desktop.\n`
    );
    cleanup();
    return;
  }

  if (command === "disconnect") {
    runtime.auth.disconnect();
    process.stdout.write("Disconnected Spotify and removed local credentials.\n");
    cleanup();
    return;
  }

  if (command === "update") {
    const check = await checkForUpdate();
    installForClaudeDesktop({ dataDir: runtime.config.dataDir });
    if (check.updateAvailable && check.latestVersion) {
      process.stdout.write(
        `Update available: v${check.currentVersion} -> v${check.latestVersion}.\n`
      );
      process.stdout.write(
        "Claude Desktop is configured to run laude-mcp@latest. Quit (Cmd + Q) and reopen Claude Desktop to use the latest version.\n"
      );
    } else {
      process.stdout.write(`Laude is up to date (v${check.currentVersion}).\n`);
    }
    cleanup();
    return;
  }

  if (command === "status") {
    const claude = checkClaudeDesktopInstallation();
    const connected = runtime.auth.hasTokens();
    const mode = runtime.context.getCurrentMode();
    const summary = runtime.preferences.getSummary();
    process.stdout.write(
      JSON.stringify(
        {
          version: getCurrentVersion(),
          claudeDesktop: claude,
          spotifyConnected: connected,
          spotifyClientIdConfigured: Boolean(runtime.auth.getClientId()),
          credentialStorage: runtime.credentials.backend,
          oauthCallback: runtime.auth.getRedirectUri(),
          dataDir: runtime.config.dataDir,
          activeMode: mode,
          preferences: summary
        },
        null,
        2
      ) + "\n"
    );
    cleanup();
    return;
  }

  if (command === "now") {
    const state = await runtime.playback.getState();
    const liveQueue = await runtime.playback.getQueue().catch(() => ({ currentlyPlaying: null, queue: [] }));
    process.stdout.write(
      JSON.stringify(
        {
          activeMode: runtime.context.getCurrentMode(),
          isPlaying: state?.isPlaying ?? false,
          currentTrack: state?.track
            ? `${state.track.name} by ${state.track.artists.join(", ")}`
            : null,
          device: state?.device?.name ?? null,
          volumePercent: state?.device?.volumePercent ?? null,
          upNext: liveQueue.queue
            .slice(0, 3)
            .map((t) => `${t.name} by ${t.artists.join(", ")}`)
        },
        null,
        2
      ) + "\n"
    );
    cleanup();
    return;
  }

  if (command === "mood") {
    const rawVibe = args.slice(1).join(" ").trim();
    if (!rawVibe) {
      throw new LaudeError(
        "invalid_input",
        "Pass any vibe or activity, e.g. 'laude mood cooking afrobeats' or 'laude mood deep focus'."
      );
    }
    const result = await runtime.transitions.transitionToVibe({
      vibe: rawVibe,
      searchQueries: [rawVibe],
      interruptCurrent: true
    });
    process.stdout.write(
      JSON.stringify(
        {
          vibe: result.vibe,
          targetVolume: result.targetVolume,
          startedTrack: result.startedTrack
            ? `${result.startedTrack.name} by ${result.startedTrack.artists.join(", ")}`
            : null,
          queuedTracks: result.queuedTracks.map((t) => `${t.name} by ${t.artists.join(", ")}`)
        },
        null,
        2
      ) + "\n"
    );
    cleanup();
    return;
  }

  if (command === "play") {
    const query = args.slice(1).join(" ").trim();
    if (query) {
      const tracks = await runtime.playback.searchTracks(query, 5);
      if (tracks.length === 0) {
        process.stdout.write(`No tracks found for "${query}".\n`);
      } else {
        await runtime.playback.playTracks(tracks, runtime.context.getCurrentMode());
        const first = tracks[0]!;
        process.stdout.write(`Playing: ${first.name} by ${first.artists.join(", ")}\n`);
      }
    } else {
      await runtime.playback.resume();
      process.stdout.write("Playback resumed.\n");
    }
    cleanup();
    return;
  }

  if (command === "queue") {
    const query = args.slice(1).join(" ").trim();
    if (!query) {
      throw new LaudeError("invalid_input", "Pass a song or artist to queue, e.g. 'laude queue Burna Boy'.");
    }
    const tracks = await runtime.playback.searchTracks(query, 3);
    const best = tracks[0];
    if (!best) {
      process.stdout.write(`No tracks found for "${query}".\n`);
    } else {
      await runtime.playback.addToQueue(best);
      process.stdout.write(`Queued next: ${best.name} by ${best.artists.join(", ")}\n`);
    }
    cleanup();
    return;
  }

  if (command === "pause") {
    await runtime.playback.pause();
    process.stdout.write("Playback paused.\n");
    cleanup();
    return;
  }

  if (command === "skip") {
    const mode = runtime.context.getCurrentMode();
    const skipped = await runtime.playback.skip(mode);
    process.stdout.write(
      skipped
        ? `Skipped: ${skipped.name} by ${skipped.artists.join(", ")}\n`
        : "Skipped to next track.\n"
    );
    cleanup();
    return;
  }

  if (command === "prev") {
    await runtime.playback.previous();
    process.stdout.write("Went back to previous track.\n");
    cleanup();
    return;
  }

  if (command === "volume") {
    const raw = args[1]?.trim();
    if (!raw) {
      throw new LaudeError("invalid_input", "Pass a volume (0-100) or relative step (+15 / -15).");
    }
    let target: number;
    if (raw.startsWith("+") || raw.startsWith("-")) {
      const delta = Number.parseInt(raw, 10);
      if (!Number.isInteger(delta)) {
        throw new LaudeError("invalid_input", "Volume change must be a whole number like +15 or -15.");
      }
      const state = await runtime.playback.getState();
      target = Math.max(0, Math.min(100, (state?.device?.volumePercent ?? 50) + delta));
    } else {
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
        throw new LaudeError("invalid_input", "Volume must be a number between 0 and 100.");
      }
      target = parsed;
    }
    const applied = await runtime.playback.setVolume(target);
    process.stdout.write(`Volume set to ${applied}%.\n`);
    cleanup();
    return;
  }

  if (command === "serve") {
    await startStdioMcpServer(runtime);
    return;
  }

  process.stderr.write(`Unknown command: ${command}\n`);
  printHelp();
  cleanup();
  process.exit(1);
}

main().catch((err: unknown) => {
  if (err instanceof LaudeError) {
    process.stderr.write(`${err.userMessage}\n`);
    process.exit(1);
  }
  process.stderr.write("Laude stopped because of an unexpected error.\n");
  process.exit(1);
});
