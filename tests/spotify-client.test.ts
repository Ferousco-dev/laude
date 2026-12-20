import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Logger } from "../src/config/logger.js";
import { SpotifyClient } from "../src/spotify/client.js";
import { SpotifyAuthManager } from "../src/spotify/oauth.js";
import { TokenStore } from "../src/spotify/token-store.js";
import { LaudeError } from "../src/spotify/types.js";

function makeClientWithMockFetch(mockFetch: typeof fetch) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-spotify-client-"));
  const store = new TokenStore(path.join(tempDir, "tokens.json"));
  store.save({
    accessToken: "valid-token",
    refreshToken: "valid-refresh",
    expiresAt: Date.now() + 3_600_000,
    scope: "user-read-playback-state"
  });
  const logger = new Logger("error");
  const auth = new SpotifyAuthManager("client-id", 0, store, logger, mockFetch);
  const client = new SpotifyClient(auth, logger, mockFetch);
  return {
    client,
    cleanup: () => fs.rmSync(tempDir, { recursive: true, force: true })
  };
}

test("SpotifyClient maps 403, 404, 429, 500, and network failures to safe LaudeError codes", async () => {
  const cases: Array<{ status: number; expectedCode: string }> = [
    { status: 403, expectedCode: "premium_required" },
    { status: 404, expectedCode: "no_active_device" },
    { status: 429, expectedCode: "rate_limited" },
    { status: 500, expectedCode: "spotify_unavailable" }
  ];

  for (const item of cases) {
    const { client, cleanup } = makeClientWithMockFetch(
      async () => new Response("error", { status: item.status })
    );
    try {
      await assert.rejects(
        () => client.getDevices(),
        (err: unknown) => err instanceof LaudeError && err.code === item.expectedCode
      );
    } finally {
      cleanup();
    }
  }

  const { client, cleanup } = makeClientWithMockFetch(async () => {
    throw new TypeError("fetch failed");
  });
  try {
    await assert.rejects(
      () => client.getDevices(),
      (err: unknown) => err instanceof LaudeError && err.code === "spotify_unavailable"
    );
  } finally {
    cleanup();
  }
});

test("SpotifyClient retries once after 401 by refreshing the access token", async () => {
  let apiCalls = 0;
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/api/token")) {
      return new Response(
        JSON.stringify({ access_token: "new-token", expires_in: 3600 }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    apiCalls += 1;
    if (apiCalls === 1) {
      return new Response("unauthorized", { status: 401 });
    }
    return new Response(JSON.stringify({ devices: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  const { client, cleanup } = makeClientWithMockFetch(mockFetch);
  try {
    const devices = await client.getDevices();
    assert.deepEqual(devices, []);
    assert.equal(apiCalls, 2);
  } finally {
    cleanup();
  }
});
