import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { LaudeRuntime } from "../runtime.js";
import { getLaudeMarkDataUri } from "../spotify/setup-page.js";
import { LaudeError } from "../spotify/types.js";
import { registerControllerTools } from "./tools/controller.js";
import { errorResult, formatTrack, okResult } from "./tools/helpers.js";
import { registerPlaybackTools } from "./tools/playback.js";
import { registerSpotifyAuthTools } from "./tools/spotify-auth.js";

export function createLaudeMcpServer(runtime: LaudeRuntime): McpServer {
  const iconDataUri = getLaudeMarkDataUri();
  const icons = iconDataUri
    ? [
        { src: iconDataUri, mimeType: "image/png", sizes: ["160x160"], theme: "light" as const },
        { src: iconDataUri, mimeType: "image/png", sizes: ["160x160"], theme: "dark" as const }
      ]
    : undefined;

  const server = new McpServer({
    name: "laude",
    title: "Laude",
    version: "0.1.0",
    description: "Adaptive music companion for developers via Spotify.",
    icons
  });

  // Core connection, playback, and full controller tools (laude_*)
  registerSpotifyAuthTools(server, runtime);
  registerPlaybackTools(server, runtime);
  registerControllerTools(server, runtime);

  // Freeform Claude-driven mood / vibe orchestrator
  server.registerTool(
    "laude_set_mood",
    {
      description:
        "Orchestrate any music mood, activity, or creative vibe decided by Claude (for example 'Cooking Afrobeats', '2AM Lagos Rain', 'Deep Focus', 'Sleep', 'Gym Hype', or 'Random Discovery'). Claude invents the vibe name, 1 to 6 Spotify search queries, optional target volume, and optional sleep timer; Laude handles track selection, deduplication, playlist blending, gradual volume fade, and continuous background queue refills locally.",
      inputSchema: {
        vibe: z
          .string()
          .min(1)
          .max(120)
          .describe("Freeform label for this mood or activity, decided by Claude."),
        searchQueries: z
          .array(z.string().min(1).max(150))
          .min(1)
          .max(6)
          .describe("1 to 6 creative Spotify search queries Claude generates to match the user's moment and taste."),
        targetVolume: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe("Optional target volume percentage (0-100). Laude fades smoothly to it."),
        preferInstrumental: z
          .boolean()
          .optional()
          .describe("Set true when lyrics would distract the user."),
        avoidKeywords: z
          .array(z.string().min(1).max(40))
          .max(10)
          .optional()
          .describe("Optional keywords to filter out of track titles/albums, e.g. ['live', 'remix', 'karaoke']."),
        interruptCurrent: z
          .boolean()
          .optional()
          .describe("True to start playing immediately; false to queue smoothly after the current song."),
        sleepTimerMinutes: z
          .number()
          .int()
          .min(1)
          .max(240)
          .optional()
          .describe("Optional sleep timer in minutes. Fades volume to 0 and pauses when done."),
        reason: z
          .string()
          .max(200)
          .optional()
          .describe("Short note explaining why Claude chose this vibe.")
      }
    },
    async (args) => {
      try {
        const result = await runtime.transitions.transitionToVibe({
          vibe: args.vibe,
          searchQueries: args.searchQueries,
          targetVolume: args.targetVolume,
          preferInstrumental: args.preferInstrumental,
          avoidKeywords: args.avoidKeywords,
          interruptCurrent: args.interruptCurrent,
          sleepTimerMinutes: args.sleepTimerMinutes,
          reason: args.reason
        });

        return okResult({
          vibe: result.vibe,
          searchQueries: result.searchQueries,
          interrupted: result.interrupted,
          targetVolume: result.targetVolume,
          sleepTimerMinutes: result.sleepTimerMinutes,
          startedTrack: result.startedTrack ? formatTrack(result.startedTrack) : null,
          queuedTracks: result.queuedTracks.map(formatTrack)
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_set_mood");
      }
    }
  );

  server.registerTool(
    "manage_queue",
    {
      description:
        "View the live Spotify queue and Laude's upcoming tracks, force a local DJ refill for the active vibe, or toggle background queue monitoring.",
      inputSchema: {
        action: z.enum(["view", "refill", "start_monitoring", "stop_monitoring"])
      }
    },
    async (args) => {
      try {
        if (args.action === "view") {
          const live = await runtime.playback.getQueue();
          const status = runtime.queue.getStatus();
          return okResult({
            activeVibe: status.vibe,
            monitoring: status.monitoring,
            currentlyPlaying: live.currentlyPlaying ? formatTrack(live.currentlyPlaying) : null,
            spotifyQueue: live.queue.slice(0, 15).map(formatTrack),
            managedUpcoming: status.managedUpcoming.map(formatTrack)
          });
        }
        if (args.action === "refill") {
          const added = await runtime.queue.ensureQueueFilled();
          return okResult({
            addedCount: added.length,
            addedTracks: added.map(formatTrack)
          });
        }
        if (args.action === "start_monitoring") {
          runtime.queue.startMonitoring();
          return okResult({ monitoring: true });
        }
        runtime.queue.stopMonitoring();
        return okResult({ monitoring: false });
      } catch (err) {
        return errorResult(err, runtime, "manage_queue");
      }
    }
  );

  server.registerTool(
    "manage_preferences",
    {
      description:
        "View or update persistent user music preferences: favorite genres, favorite artists, disliking the current track, or explicit content setting.",
      inputSchema: {
        action: z.enum([
          "summary",
          "add_genre",
          "remove_genre",
          "add_artist",
          "remove_artist",
          "dislike_current_track",
          "set_explicit",
          "set_no_repeat_count"
        ]),
        value: z.string().max(120).optional().describe("Genre name, artist name, or reason for disliking."),
        explicitAllowed: z.boolean().optional(),
        noRepeatHistoryCount: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Number of recently played tracks that will never be re-queued (default 50).")
      }
    },
    async (args) => {
      try {
        switch (args.action) {
          case "summary":
            return okResult({ preferences: runtime.preferences.getSummary() });
          case "add_genre":
            if (!args.value?.trim()) {
              throw new LaudeError("invalid_input", "Tell me which genre you want to add.");
            }
            runtime.preferences.addFavoriteGenre(args.value);
            return okResult({ preferences: runtime.preferences.getSummary() });
          case "remove_genre":
            if (!args.value?.trim()) {
              throw new LaudeError("invalid_input", "Tell me which genre you want to remove.");
            }
            runtime.preferences.removeFavoriteGenre(args.value);
            return okResult({ preferences: runtime.preferences.getSummary() });
          case "add_artist":
            if (!args.value?.trim()) {
              throw new LaudeError("invalid_input", "Tell me which artist you want to add.");
            }
            runtime.preferences.addFavoriteArtist(args.value);
            return okResult({ preferences: runtime.preferences.getSummary() });
          case "remove_artist":
            if (!args.value?.trim()) {
              throw new LaudeError("invalid_input", "Tell me which artist you want to remove.");
            }
            runtime.preferences.removeFavoriteArtist(args.value);
            return okResult({ preferences: runtime.preferences.getSummary() });
          case "dislike_current_track": {
            const state = await runtime.playback.getState();
            if (!state?.track) {
              throw new LaudeError("invalid_input", "Nothing is playing right now to dislike.");
            }
            runtime.preferences.dislikeTrack(
              state.track.id,
              state.track.name,
              state.track.artists[0] ?? "Unknown Artist",
              args.value
            );
            await runtime.playback.skip(runtime.context.getCurrentMode());
            return okResult({
              dislikedTrack: formatTrack(state.track),
              message: "Marked as disliked and skipped to the next track."
            });
          }
          case "set_explicit":
            runtime.preferences.setSetting("explicitAllowed", args.explicitAllowed ?? true);
            return okResult({ preferences: runtime.preferences.getSummary() });
          case "set_no_repeat_count":
            if (args.noRepeatHistoryCount === undefined) {
              throw new LaudeError("invalid_input", "Provide noRepeatHistoryCount between 1 and 500.");
            }
            runtime.preferences.setNoRepeatHistoryCount(args.noRepeatHistoryCount);
            return okResult({ preferences: runtime.preferences.getSummary() });
        }
      } catch (err) {
        return errorResult(err, runtime, "manage_preferences");
      }
    }
  );

  server.registerTool(
    "list_devices",
    {
      description: "List available Spotify Connect devices and optionally set a preferred device.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {
        selectDeviceId: z.string().optional().describe("Optional device ID to prefer for playback.")
      }
    },
    async (args) => {
      try {
        if (args.selectDeviceId) {
          runtime.playback.setPreferredDevice(args.selectDeviceId);
        }
        const devices = await runtime.playback.getDevices();
        return okResult({ devices });
      } catch (err) {
        return errorResult(err, runtime, "list_devices");
      }
    }
  );

  return server;
}

export async function startStdioMcpServer(runtime: LaudeRuntime): Promise<void> {
  const server = createLaudeMcpServer(runtime);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  runtime.logger.info("mcp_server_started", { transport: "stdio" });
}
