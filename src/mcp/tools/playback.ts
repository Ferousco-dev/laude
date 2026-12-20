import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { LaudeRuntime } from "../../runtime.js";
import { LaudeError } from "../../spotify/types.js";
import { errorResult, formatTrack, okResult } from "./helpers.js";

export function registerPlaybackTools(server: McpServer, runtime: LaudeRuntime): void {
  server.registerTool(
    "laude_play_music",
    {
      description:
        "Start or resume Spotify playback. Pass a search query (song, artist, or vibe) to search and play immediately, or omit query to resume.",
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Optional song, artist, or vibe to search and play immediately."),
        deviceId: z.string().optional().describe("Optional Spotify Connect device ID.")
      }
    },
    async (args) => {
      try {
        if (args.query) {
          const tracks = await runtime.playback.searchTracks(args.query, 5);
          const dislikedIds = runtime.preferences.getDislikedTrackIds();
          const filtered = tracks.filter((t) => !dislikedIds.has(t.id));
          if (filtered.length === 0) {
            return okResult({
              played: false,
              message: `No matching tracks were found for "${args.query}".`
            });
          }
          await runtime.playback.playTracks(
            filtered.slice(0, 5),
            runtime.context.getCurrentMode(),
            args.deviceId
          );
          runtime.queue.startMonitoring();
          return okResult({
            action: "playing",
            startedTrack: filtered[0] ? formatTrack(filtered[0]) : null,
            queuedTracks: filtered.slice(1, 5).map(formatTrack)
          });
        }

        await runtime.playback.resume(args.deviceId);
        runtime.queue.startMonitoring();
        return okResult({ action: "resumed", message: "Playback resumed." });
      } catch (err) {
        return errorResult(err, runtime, "laude_play_music");
      }
    }
  );

  server.registerTool(
    "laude_pause_music",
    {
      description: "Pause current Spotify playback.",
      inputSchema: {
        deviceId: z.string().optional().describe("Optional Spotify Connect device ID.")
      }
    },
    async (args) => {
      try {
        runtime.transitions.cancelActiveRoutines();
        await runtime.playback.pause(args.deviceId);
        runtime.queue.stopMonitoring();
        return okResult({ action: "paused", message: "Playback paused." });
      } catch (err) {
        return errorResult(err, runtime, "laude_pause_music");
      }
    }
  );

  server.registerTool(
    "laude_skip_track",
    {
      description:
        "Skip to the next track on Spotify. If the user skips twice in a row, Laude rotates its DJ selection automatically to find a fresher vibe.",
      inputSchema: {
        deviceId: z.string().optional().describe("Optional Spotify Connect device ID.")
      }
    },
    async (args) => {
      try {
        const vibe = runtime.context.getActiveVibe();
        const skipped = await runtime.playback.skip(vibe.name, args.deviceId);
        const { adapted, addedTracks } = await runtime.queue.handleUserSkip(vibe);
        return okResult({
          action: "skipped",
          skippedTrack: skipped ? formatTrack(skipped) : null,
          djAdapted: adapted,
          addedToQueue: addedTracks.map(formatTrack)
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_skip_track");
      }
    }
  );

  server.registerTool(
    "laude_previous_track",
    {
      description: "Go back to the previous track on Spotify.",
      inputSchema: {
        deviceId: z.string().optional().describe("Optional Spotify Connect device ID.")
      }
    },
    async (args) => {
      try {
        await runtime.playback.previous(args.deviceId);
        return okResult({
          action: "previous",
          message: "Went back to the previous track."
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_previous_track");
      }
    }
  );

  server.registerTool(
    "laude_queue_track",
    {
      description:
        "Search Spotify for a song or artist and add the best match to the upcoming queue without interrupting what is currently playing.",
      inputSchema: {
        query: z.string().min(1).max(200).describe("Song title, artist, or search phrase to queue next."),
        deviceId: z.string().optional().describe("Optional Spotify Connect device ID.")
      }
    },
    async (args) => {
      try {
        const tracks = await runtime.playback.searchTracks(args.query, 5);
        const dislikedIds = runtime.preferences.getDislikedTrackIds();
        const best = tracks.find((t) => !dislikedIds.has(t.id));
        if (!best) {
          return okResult({
            queued: false,
            message: `No matching track was found for "${args.query}".`
          });
        }
        await runtime.playback.addToQueue(best, args.deviceId);
        return okResult({
          queued: true,
          track: formatTrack(best),
          message: `Added ${formatTrack(best)} to your queue.`
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_queue_track");
      }
    }
  );

  server.registerTool(
    "laude_set_volume",
    {
      description:
        "Set Spotify playback volume to an exact percentage (0-100) or adjust it relatively with delta (e.g. +15 or -15 for 'turn it up' / 'quieter').",
      inputSchema: {
        volumePercent: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe("Exact volume percentage from 0 to 100."),
        delta: z
          .number()
          .int()
          .min(-100)
          .max(100)
          .optional()
          .describe("Relative volume change, e.g. 15 for louder or -15 for quieter."),
        deviceId: z.string().optional().describe("Optional Spotify Connect device ID.")
      }
    },
    async (args) => {
      try {
        if (args.volumePercent === undefined && args.delta === undefined) {
          throw new LaudeError(
            "invalid_input",
            "Tell me a target volume (0 to 100) or how much louder/quieter to go."
          );
        }

        runtime.transitions.cancelActiveRoutines();
        let target = args.volumePercent;
        if (target === undefined && args.delta !== undefined) {
          const state = await runtime.playback.getState();
          const currentVolume = state?.device?.volumePercent ?? 50;
          target = Math.max(0, Math.min(100, currentVolume + args.delta));
        }

        const applied = await runtime.playback.setVolume(target ?? 50, args.deviceId);
        return okResult({
          volumePercent: applied,
          message: `Volume set to ${applied}%.`
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_set_volume");
      }
    }
  );

  server.registerTool(
    "laude_get_current_track",
    {
      description:
        "Get the currently playing Spotify track, playback state, volume, device, active Laude mood, and next queued tracks.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {}
    },
    async () => {
      try {
        const state = await runtime.playback.getState();
        const queueStatus = runtime.queue.getStatus();
        let upcoming: string[] = queueStatus.managedUpcoming.slice(0, 3).map(formatTrack);

        if (upcoming.length === 0) {
          try {
            const liveQueue = await runtime.playback.getQueue();
            upcoming = liveQueue.queue.slice(0, 3).map(formatTrack);
          } catch {
            // Queue lookup is best-effort for status display.
          }
        }

        return okResult({
          isPlaying: state?.isPlaying ?? false,
          currentTrack: state?.track
            ? {
                id: state.track.id,
                name: state.track.name,
                artists: state.track.artists,
                album: state.track.album,
                formatted: formatTrack(state.track)
              }
            : null,
          progressMs: state?.progressMs ?? 0,
          durationMs: state?.track?.durationMs ?? 0,
          device: state?.device
            ? {
                name: state.device.name,
                type: state.device.type,
                volumePercent: state.device.volumePercent
              }
            : null,
          activeVibe: queueStatus.vibe,
          autoDjActive: queueStatus.monitoring,
          upcomingTracks: upcoming,
          sleepTimerRemainingMinutes: runtime.transitions.getSleepTimerRemainingMinutes()
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_get_current_track");
      }
    }
  );
}
