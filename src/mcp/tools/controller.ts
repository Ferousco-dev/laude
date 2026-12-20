import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { LaudeRuntime } from "../../runtime.js";
import { LaudeError, type SpotifyTrack } from "../../spotify/types.js";
import { errorResult, formatTrack, okResult } from "./helpers.js";

export function registerControllerTools(server: McpServer, runtime: LaudeRuntime): void {
  server.registerTool(
    "laude_queue_setlist",
    {
      description:
        "Build and play or queue a creative multi-track setlist from 1 to 10 song, artist, or vibe queries invented by Claude. Automatically resolves each query on Spotify, removes duplicates and disliked tracks, and starts playing or adds them to the queue in order.",
      inputSchema: {
        queries: z
          .array(z.string().min(1).max(150))
          .min(1)
          .max(10)
          .describe("Ordered list of track, artist, or vibe queries to resolve into a setlist."),
        playImmediately: z
          .boolean()
          .optional()
          .describe("Set true to start playing the setlist immediately; false (default) queues it after the current song."),
        deviceId: z.string().optional()
      }
    },
    async (args) => {
      try {
        const dislikedIds = runtime.preferences.getDislikedTrackIds();
        const seenIds = new Set<string>();
        const resolved: SpotifyTrack[] = [];

        const results = await Promise.all(
          args.queries.map((q) => runtime.playback.searchTracks(q, 5).catch(() => []))
        );

        for (const batch of results) {
          const match = batch.find((t) => !dislikedIds.has(t.id) && !seenIds.has(t.id));
          if (match) {
            seenIds.add(match.id);
            resolved.push(match);
          }
        }

        if (resolved.length === 0) {
          return okResult({
            resolvedCount: 0,
            message: "No matching tracks were found for that setlist."
          });
        }

        if (args.playImmediately) {
          await runtime.playback.playTracks(
            resolved,
            runtime.context.getCurrentMode(),
            args.deviceId
          );
          runtime.queue.startMonitoring();
          return okResult({
            action: "playing_setlist",
            startedTrack: resolved[0] ? formatTrack(resolved[0]) : null,
            tracks: resolved.map(formatTrack)
          });
        }

        for (const track of resolved) {
          await runtime.playback.addToQueue(track, args.deviceId);
        }
        return okResult({
          action: "queued_setlist",
          queuedCount: resolved.length,
          tracks: resolved.map(formatTrack)
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_queue_setlist");
      }
    }
  );

  server.registerTool(
    "laude_seek",
    {
      description:
        "Seek to an exact timestamp (positionSeconds) or jump forward/backward (deltaSeconds, e.g. 30 or -15) in the current Spotify track. Use positionSeconds: 0 to restart the song.",
      inputSchema: {
        positionSeconds: z.number().min(0).max(7200).optional(),
        deltaSeconds: z.number().min(-600).max(600).optional(),
        deviceId: z.string().optional()
      }
    },
    async (args) => {
      try {
        if (args.positionSeconds === undefined && args.deltaSeconds === undefined) {
          throw new LaudeError("invalid_input", "Provide positionSeconds or deltaSeconds to seek.");
        }

        let targetMs = args.positionSeconds !== undefined ? args.positionSeconds * 1000 : 0;
        if (args.positionSeconds === undefined && args.deltaSeconds !== undefined) {
          const state = await runtime.playback.getState();
          const currentMs = state?.progressMs ?? 0;
          const durationMs = state?.track?.durationMs ?? Number.MAX_SAFE_INTEGER;
          targetMs = Math.max(0, Math.min(durationMs, currentMs + args.deltaSeconds * 1000));
        }

        const appliedMs = await runtime.playback.seek(targetMs, args.deviceId);
        return okResult({
          positionSeconds: Math.round(appliedMs / 1000),
          message: `Seeked to ${Math.round(appliedMs / 1000)}s.`
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_seek");
      }
    }
  );

  server.registerTool(
    "laude_set_playback_options",
    {
      description:
        "Control Spotify playback options: toggle shuffle, set repeat mode (off, track, context), or transfer playback to another Spotify Connect device by ID or name.",
      inputSchema: {
        shuffle: z.boolean().optional().describe("Turn shuffle on (true) or off (false)."),
        repeat: z.enum(["off", "track", "context"]).optional().describe("Repeat mode."),
        transferToDevice: z
          .string()
          .max(120)
          .optional()
          .describe("Device ID or partial name (e.g. 'iPhone', 'MacBook') to transfer playback to.")
      }
    },
    async (args) => {
      try {
        const applied: Record<string, unknown> = {};

        if (args.transferToDevice) {
          const devices = await runtime.playback.getDevices();
          const query = args.transferToDevice.trim().toLowerCase();
          const target = devices.find(
            (d) => !d.isRestricted && (d.id === args.transferToDevice || d.name.toLowerCase().includes(query))
          );
          if (!target) {
            throw new LaudeError(
              "no_active_device",
              `Could not find an available Spotify device matching "${args.transferToDevice}".`
            );
          }
          await runtime.spotify.transferPlayback(target.id, true);
          runtime.playback.setPreferredDevice(target.id);
          applied.transferredTo = target.name;
        }

        const deviceId =
          args.shuffle !== undefined || args.repeat !== undefined
            ? await runtime.playback.resolveDeviceId()
            : undefined;

        if (args.shuffle !== undefined && deviceId) {
          await runtime.spotify.setShuffle(args.shuffle, deviceId);
          applied.shuffle = args.shuffle;
        }

        if (args.repeat !== undefined && deviceId) {
          await runtime.spotify.setRepeat(args.repeat, deviceId);
          applied.repeat = args.repeat;
        }

        return okResult({ applied });
      } catch (err) {
        return errorResult(err, runtime, "laude_set_playback_options");
      }
    }
  );

  server.registerTool(
    "laude_like_track",
    {
      description:
        "Save (like) or remove (unlike) the currently playing song in the user's Spotify Liked Songs library.",
      inputSchema: {
        action: z.enum(["like", "unlike"]).default("like"),
        trackId: z.string().optional().describe("Optional Spotify track ID; defaults to the currently playing track.")
      }
    },
    async (args) => {
      try {
        let trackId = args.trackId;
        let trackLabel = trackId ?? "";

        if (!trackId) {
          const state = await runtime.playback.getState();
          if (!state?.track) {
            throw new LaudeError("invalid_input", "Nothing is playing right now to save or remove.");
          }
          trackId = state.track.id;
          trackLabel = formatTrack(state.track);
        }

        if (args.action === "like") {
          await runtime.spotify.saveTrack(trackId);
          return okResult({ liked: true, track: trackLabel, message: `Saved ${trackLabel} to Liked Songs.` });
        }
        await runtime.spotify.removeSavedTrack(trackId);
        return okResult({ liked: false, track: trackLabel, message: `Removed ${trackLabel} from Liked Songs.` });
      } catch (err) {
        return errorResult(err, runtime, "laude_like_track");
      }
    }
  );

  server.registerTool(
    "laude_playlists",
    {
      description:
        "Full Spotify playlist control: list the user's playlists, play a playlist by name or ID, create a new playlist (optionally filled with track queries), or add the currently playing song to a playlist.",
      inputSchema: {
        action: z.enum(["list", "play", "create", "add_current_track"]),
        playlist: z
          .string()
          .max(150)
          .optional()
          .describe("Playlist name or ID (for play, create, or add_current_track)."),
        description: z.string().max(300).optional().describe("Description when creating a playlist."),
        isPublic: z.boolean().optional().describe("Whether a newly created playlist is public (default false)."),
        trackQueries: z
          .array(z.string().min(1).max(150))
          .max(25)
          .optional()
          .describe("Optional track queries to search and add when creating a playlist.")
      }
    },
    async (args) => {
      try {
        if (args.action === "list") {
          const playlists = await runtime.spotify.getUserPlaylists(30);
          return okResult({ playlists });
        }

        if (args.action === "play") {
          if (!args.playlist?.trim()) {
            throw new LaudeError("invalid_input", "Tell me which playlist name or ID to play.");
          }
          const playlists = await runtime.spotify.getUserPlaylists(30);
          const q = args.playlist.trim().toLowerCase();
          const found = playlists.find(
            (p) => p.id === args.playlist || p.name.toLowerCase().includes(q)
          );
          if (!found) {
            throw new LaudeError("invalid_input", `Could not find a playlist matching "${args.playlist}".`);
          }
          const deviceId = await runtime.playback.resolveDeviceId();
          await runtime.spotify.play({ contextUri: `spotify:playlist:${found.id}`, deviceId });
          runtime.queue.startMonitoring();
          return okResult({ playingPlaylist: found.name, trackCount: found.trackCount });
        }

        if (args.action === "create") {
          if (!args.playlist?.trim()) {
            throw new LaudeError("invalid_input", "Give me a name for the new playlist.");
          }
          const userId = await runtime.spotify.getCurrentUserId();
          const created = await runtime.spotify.createPlaylist(
            userId,
            args.playlist.trim(),
            args.description?.trim() ?? "Created with Laude",
            args.isPublic ?? false
          );
          const addedTracks: string[] = [];
          if (args.trackQueries && args.trackQueries.length > 0) {
            const batches = await Promise.all(
              args.trackQueries.map((q) => runtime.playback.searchTracks(q, 3).catch(() => []))
            );
            const uris: string[] = [];
            const seen = new Set<string>();
            for (const batch of batches) {
              const first = batch.find((t) => !seen.has(t.id));
              if (first) {
                seen.add(first.id);
                uris.push(first.uri);
                addedTracks.push(formatTrack(first));
              }
            }
            if (uris.length > 0) {
              await runtime.spotify.addTracksToPlaylist(created.id, uris);
            }
          }
          return okResult({
            created: true,
            playlistId: created.id,
            url: created.url,
            name: args.playlist.trim(),
            addedTracks
          });
        }

        // add_current_track
        if (!args.playlist?.trim()) {
          throw new LaudeError("invalid_input", "Tell me which playlist to add the current song to.");
        }
        const state = await runtime.playback.getState();
        if (!state?.track) {
          throw new LaudeError("invalid_input", "Nothing is playing right now to add to a playlist.");
        }
        const playlists = await runtime.spotify.getUserPlaylists(30);
        const q = args.playlist.trim().toLowerCase();
        const found = playlists.find(
          (p) => p.id === args.playlist || p.name.toLowerCase().includes(q)
        );
        if (!found) {
          throw new LaudeError("invalid_input", `Could not find a playlist matching "${args.playlist}".`);
        }
        await runtime.spotify.addTracksToPlaylist(found.id, [state.track.uri]);
        return okResult({
          added: true,
          playlist: found.name,
          track: formatTrack(state.track)
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_playlists");
      }
    }
  );

  server.registerTool(
    "laude_get_taste_profile",
    {
      description:
        "Read the user's real Spotify Top Artists, Top Tracks, Recently Played tracks, and saved Laude preferences so Claude understands their exact musical taste before curating a creative setlist or mood.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {}
    },
    async () => {
      try {
        const [topArtists, topTracks, recentlyPlayed] = await Promise.all([
          runtime.spotify.getTopArtists(10).catch(() => []),
          runtime.spotify.getTopTracks(10).catch(() => []),
          runtime.spotify.getRecentlyPlayed(10).catch(() => [])
        ]);

        return okResult({
          preferences: runtime.preferences.getSummary(),
          topArtists: topArtists.map((a) => ({ name: a.name, genres: a.genres.slice(0, 3) })),
          topTracks: topTracks.map(formatTrack),
          recentlyPlayed: recentlyPlayed.map(formatTrack)
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_get_taste_profile");
      }
    }
  );
}
