import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FileCredentialStorage } from "../src/auth/secure-storage.js";
import { createLaudeMcpServer } from "../src/mcp/server.js";
import { createLaudeRuntime } from "../src/runtime.js";
import { makeTrack, MockSpotifyProvider } from "./mock-spotify.js";

test("MCP server exposes laude_* auth and playback tools, manages connection state, and masks errors cleanly", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-mcp-test-"));
  const spotify = new MockSpotifyProvider();
  spotify.catalog = [
    makeTrack({ id: "m1", name: "Deep Focus Ambient 1", artists: ["Focus A"] }),
    makeTrack({ id: "m2", name: "Deep Focus Ambient 2", artists: ["Focus B"] }),
    makeTrack({ id: "m3", name: "Deep Focus Ambient 3", artists: ["Focus C"] }),
    makeTrack({ id: "m4", name: "Deep Focus Ambient 4", artists: ["Focus D"] })
  ];

  const credentials = new FileCredentialStorage(path.join(tempDir, "tokens.json"));
  const runtime = createLaudeRuntime({
    config: {
      spotifyClientId: "test-client-id-12345",
      oauthPort: 43821,
      dataDir: tempDir,
      dbPath: path.join(tempDir, "laude.db"),
      tokenPath: path.join(tempDir, "tokens.json"),
      logLevel: "error"
    },
    spotifyOverride: spotify,
    credentialsOverride: credentials,
    delayImpl: async () => {}
  });

  const server = createLaudeMcpServer(runtime);
  const client = new Client({ name: "laude-test-client", version: "0.1.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const listed = await client.listTools();
    const toolNames = listed.tools.map((t) => t.name);
    for (const expected of [
      "laude_connect_spotify",
      "laude_disconnect_spotify",
      "laude_get_connection_status",
      "laude_play_music",
      "laude_pause_music",
      "laude_skip_track",
      "laude_previous_track",
      "laude_queue_track",
      "laude_queue_setlist",
      "laude_seek",
      "laude_set_playback_options",
      "laude_like_track",
      "laude_playlists",
      "laude_get_taste_profile",
      "laude_set_volume",
      "laude_get_current_track",
      "laude_set_mood",
      "manage_preferences"
    ]) {
      assert.ok(toolNames.includes(expected), `Missing tool: ${expected}`);
    }

    // Check disconnected state first.
    const statusBefore = await client.callTool({ name: "laude_get_connection_status", arguments: {} });
    const statusBeforePayload = JSON.parse(
      (statusBefore.content as Array<{ type: string; text: string }>)[0]!.text
    ) as { ok: boolean; connected: boolean };
    assert.equal(statusBeforePayload.ok, true);
    assert.equal(statusBeforePayload.connected, false);

    // Simulate stored tokens and verify status + disconnect.
    credentials.save({
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      expiresAt: Date.now() + 3_600_000,
      scope: "user-read-playback-state"
    });
    const statusConnected = await client.callTool({ name: "laude_get_connection_status", arguments: {} });
    const statusConnectedPayload = JSON.parse(
      (statusConnected.content as Array<{ type: string; text: string }>)[0]!.text
    ) as { ok: boolean; connected: boolean; activeDeviceName: string | null };
    assert.equal(statusConnectedPayload.connected, true);
    assert.equal(statusConnectedPayload.activeDeviceName, "MacBook Pro");

    // Play via freeform laude_set_mood orchestrated by Claude and inspect with laude_get_current_track.
    const playRes = await client.callTool({
      name: "laude_set_mood",
      arguments: {
        vibe: "Cooking at 2AM",
        searchQueries: ["late night afrobeats", "ambient coding"],
        interruptCurrent: true
      }
    });
    const playPayload = JSON.parse(
      (playRes.content as Array<{ type: string; text: string }>)[0]!.text
    ) as { ok: boolean; vibe: string; startedTrack: string };
    assert.equal(playPayload.ok, true);
    assert.equal(playPayload.vibe, "Cooking at 2AM");
    assert.ok(playPayload.startedTrack.includes("Deep Focus Ambient"));

    const currentRes = await client.callTool({ name: "laude_get_current_track", arguments: {} });
    const currentPayload = JSON.parse(
      (currentRes.content as Array<{ type: string; text: string }>)[0]!.text
    ) as { ok: boolean; isPlaying: boolean; currentTrack: { formatted: string } };
    assert.equal(currentPayload.isPlaying, true);
    assert.ok(currentPayload.currentTrack.formatted.includes("Deep Focus Ambient"));

    // Pause, skip, previous, queue, and relative volume.
    await client.callTool({ name: "laude_set_volume", arguments: { volumePercent: 40 } });
    assert.equal(spotify.volumeHistory[spotify.volumeHistory.length - 1], 40);

    await client.callTool({ name: "laude_set_volume", arguments: { delta: -15 } });
    assert.equal(spotify.volumeHistory[spotify.volumeHistory.length - 1], 25);

    await client.callTool({ name: "laude_queue_track", arguments: { query: "Deep Focus" } });
    assert.ok(spotify.queuedUris.length >= 1);

    await client.callTool({ name: "laude_skip_track", arguments: {} });
    assert.equal(spotify.skipCalls, 1);

    await client.callTool({ name: "laude_previous_track", arguments: {} });
    assert.equal(spotify.previousCalls, 1);

    // Full controller tools: setlist, seek, playback options, like, playlists, taste profile.
    await client.callTool({
      name: "laude_queue_setlist",
      arguments: { queries: ["Deep Focus Ambient 1", "Deep Focus Ambient 2"], playImmediately: false }
    });
    await client.callTool({ name: "laude_seek", arguments: { positionSeconds: 45 } });
    assert.equal(spotify.playbackState?.progressMs, 45_000);

    await client.callTool({
      name: "laude_set_playback_options",
      arguments: { shuffle: true, repeat: "track", transferToDevice: "MacBook" }
    });
    assert.equal(spotify.shuffleState, true);
    assert.equal(spotify.repeatState, "track");
    assert.equal(spotify.transferredDeviceId, "device-mac");

    await client.callTool({ name: "laude_like_track", arguments: { action: "like" } });
    assert.ok(spotify.likedTrackIds.size >= 1);

    const plCreate = await client.callTool({
      name: "laude_playlists",
      arguments: {
        action: "create",
        playlist: "Lagos 2AM Coding",
        trackQueries: ["Deep Focus Ambient 1"]
      }
    });
    const plPayload = JSON.parse(
      (plCreate.content as Array<{ type: string; text: string }>)[0]!.text
    ) as { ok: boolean; created: boolean };
    assert.equal(plPayload.ok, true);
    assert.equal(plPayload.created, true);

    spotify.topArtists = [{ id: "a1", name: "Burna Boy", genres: ["afrobeats"] }];
    const tasteRes = await client.callTool({ name: "laude_get_taste_profile", arguments: {} });
    const tastePayload = JSON.parse(
      (tasteRes.content as Array<{ type: string; text: string }>)[0]!.text
    ) as { ok: boolean; topArtists: Array<{ name: string }> };
    assert.equal(tastePayload.ok, true);
    assert.equal(tastePayload.topArtists[0]?.name, "Burna Boy");

    await client.callTool({ name: "laude_pause_music", arguments: {} });
    assert.equal(spotify.pauseCalls, 1);

    // Disconnect removes saved tokens.
    const disconnectRes = await client.callTool({ name: "laude_disconnect_spotify", arguments: {} });
    const disconnectPayload = JSON.parse(
      (disconnectRes.content as Array<{ type: string; text: string }>)[0]!.text
    ) as { ok: boolean; connected: boolean };
    assert.equal(disconnectPayload.ok, true);
    assert.equal(disconnectPayload.connected, false);
    assert.equal(credentials.load(), null);

    // Simulate no available Spotify device to verify masked plain error response.
    spotify.devices = [];
    const errRes = await client.callTool({
      name: "laude_set_volume",
      arguments: { volumePercent: 50 }
    });
    assert.equal(errRes.isError, true);
    const errPayload = JSON.parse(
      (errRes.content as Array<{ type: string; text: string }>)[0]!.text
    ) as { ok: boolean; error: string; message: string };
    assert.equal(errPayload.ok, false);
    assert.equal(errPayload.error, "no_active_device");
    assert.ok(errPayload.message.includes("Open Spotify"));
  } finally {
    await client.close();
    await server.close();
    runtime.shutdown();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
