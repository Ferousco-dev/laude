import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Logger } from "../src/config/logger.js";
import {
  generatePkcePair,
  openSpotifyUrl,
  SPOTIFY_SCOPES,
  SpotifyAuthManager,
  timingSafeStateEqual
} from "../src/spotify/oauth.js";
import { TokenStore } from "../src/spotify/token-store.js";

test("PKCE S256 verifier and challenge match RFC 7636", () => {
  const { verifier, challenge } = generatePkcePair();
  assert.ok(verifier.length >= 43);
  const recomputed = crypto.createHash("sha256").update(verifier).digest("base64url");
  assert.equal(challenge, recomputed);
});

test("timingSafeStateEqual rejects mismatched or different-length OAuth states", () => {
  assert.equal(timingSafeStateEqual("abc123", "abc123"), true);
  assert.equal(timingSafeStateEqual("abc123", "abc124"), false);
  assert.equal(timingSafeStateEqual("abc123", "short"), false);
});

test("openSpotifyUrl blocks non-Spotify and non-HTTPS URLs (SEC-3)", () => {
  assert.throws(() => openSpotifyUrl("http://accounts.spotify.com/authorize"), /unexpected sign-in URL/i);
  assert.throws(() => openSpotifyUrl("https://evil.example.com/authorize"), /unexpected sign-in URL/i);
  assert.throws(() => openSpotifyUrl("file:///etc/passwd"), /unexpected sign-in URL/i);
});

test("TokenStore writes tokens with 0600 permissions and single-flight refresh runs once under concurrency", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-auth-test-"));
  const tokenPath = path.join(tempDir, "tokens.json");

  try {
    const store = new TokenStore(tokenPath);
    store.save({
      accessToken: "expired-token",
      refreshToken: "refresh-token-1",
      expiresAt: Date.now() - 10_000,
      scope: "user-read-playback-state"
    });

    const mode = fs.statSync(tokenPath).mode & 0o777;
    assert.equal(mode, 0o600);

    let fetchCalls = 0;
    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(
        JSON.stringify({
          access_token: "fresh-access-token",
          refresh_token: "refresh-token-2",
          expires_in: 3600
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const auth = new SpotifyAuthManager("client-id", 43821, store, new Logger("error"), mockFetch);

    // 5 concurrent callers racing on an expired token must share one refresh request.
    const tokens = await Promise.all([
      auth.getValidAccessToken(),
      auth.getValidAccessToken(),
      auth.getValidAccessToken(),
      auth.getValidAccessToken(),
      auth.getValidAccessToken()
    ]);

    assert.equal(fetchCalls, 1);
    for (const token of tokens) {
      assert.equal(token, "fresh-access-token");
    }
    assert.equal(store.load()?.refreshToken, "refresh-token-2");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("SPOTIFY_SCOPES requests only the implemented full-controller scopes", () => {
  const scopes = SPOTIFY_SCOPES.split(" ").sort();
  assert.deepEqual(scopes, [
    "playlist-modify-private",
    "playlist-modify-public",
    "playlist-read-collaborative",
    "playlist-read-private",
    "user-library-modify",
    "user-library-read",
    "user-modify-playback-state",
    "user-read-currently-playing",
    "user-read-playback-state",
    "user-read-recently-played",
    "user-top-read"
  ]);
});

test("runInteractiveAuth allocates dynamic port 0 on 127.0.0.1, exchanges code, and closes server", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-oauth-port0-"));
  const tokenPath = path.join(tempDir, "tokens.json");

  try {
    const store = new TokenStore(tokenPath);
    let exchangedRedirectUri = "";
    const mockFetch: typeof fetch = async (_input, init) => {
      const params = new URLSearchParams(String(init?.body ?? ""));
      exchangedRedirectUri = params.get("redirect_uri") ?? "";
      return new Response(
        JSON.stringify({
          access_token: "live-access-token",
          refresh_token: "live-refresh-token",
          expires_in: 3600,
          scope: SPOTIFY_SCOPES
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const auth = new SpotifyAuthManager("client-id-123", 0, store, new Logger("error"), mockFetch, 5_000);
    let capturedRedirectUri = "";

    const tokens = await auth.runInteractiveAuth((authUrl, redirectUri) => {
      capturedRedirectUri = redirectUri;
      const parsed = new URL(authUrl);
      const state = parsed.searchParams.get("state") ?? "";
      // Simulate Spotify redirecting the user's browser back to our dynamic 127.0.0.1:<port>/callback
      void fetch(`${redirectUri}?code=test-auth-code&state=${encodeURIComponent(state)}`);
    });

    assert.match(capturedRedirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    assert.notEqual(capturedRedirectUri, "http://127.0.0.1:0/callback");
    assert.equal(exchangedRedirectUri, capturedRedirectUri);
    assert.equal(tokens.accessToken, "live-access-token");
    assert.equal(store.load()?.refreshToken, "live-refresh-token");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("runInteractiveAuth rejects denied permissions and closes callback server cleanly", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-oauth-denied-"));
  const tokenPath = path.join(tempDir, "tokens.json");

  try {
    const store = new TokenStore(tokenPath);
    const auth = new SpotifyAuthManager("client-id-123", 0, store, new Logger("error"), fetch, 5_000);

    await assert.rejects(
      () =>
        auth.runInteractiveAuth((_authUrl, redirectUri) => {
          void fetch(`${redirectUri}?error=access_denied`);
        }),
      /cancelled/i
    );
    assert.equal(store.load(), null);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("runGuidedSetupAndAuth serves local /setup with token check, saves client ID, redirects to Spotify, and finishes PKCE", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-guided-setup-"));
  const tokenPath = path.join(tempDir, "tokens.json");

  try {
    const store = new TokenStore(tokenPath);
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          access_token: "guided-access",
          refresh_token: "guided-refresh",
          expires_in: 3600,
          scope: SPOTIFY_SCOPES
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const auth = new SpotifyAuthManager(null, 0, store, new Logger("error"), mockFetch, 5_000);
    let savedClientId = "";
    let badTokenStatus = 0;

    const result = await auth.runGuidedSetupAndAuth({
      onClientIdSaved: (id) => {
        savedClientId = id;
      },
      onSetupUrl: (setupUrl, redirectUri) => {
        void (async () => {
          const parsedSetup = new URL(setupUrl);
          const token = parsedSetup.searchParams.get("t") ?? "";

          // Wrong token must be rejected with 403.
          const badRes = await fetch(`${parsedSetup.origin}/setup?t=wrong-token`);
          badTokenStatus = badRes.status;

          // Valid GET /setup renders the local onboarding page and allows Spotify redirect in CSP.
          const pageRes = await fetch(setupUrl);
          assert.equal(pageRes.status, 200);
          const csp = pageRes.headers.get("content-security-policy") ?? "";
          assert.ok(csp.includes("https://accounts.spotify.com"), "CSP form-action must allow redirect to Spotify");

          // POST /setup with Client ID redirects (303) to Spotify authorize URL.
          const postRes = await fetch(`${parsedSetup.origin}/setup`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              t: token,
              client_id: "0123456789abcdef0123456789abcdef"
            }).toString(),
            redirect: "manual"
          });
          assert.equal(postRes.status, 303);
          const spotifyLocation = postRes.headers.get("location") ?? "";
          const spotifyUrl = new URL(spotifyLocation);
          const state = spotifyUrl.searchParams.get("state") ?? "";

          // Simulate Spotify redirecting back to /callback.
          await fetch(`${redirectUri}?code=guided-code&state=${encodeURIComponent(state)}`);
        })();
      }
    });

    assert.equal(badTokenStatus, 403);
    assert.equal(savedClientId, "0123456789abcdef0123456789abcdef");
    assert.equal(result.tokens.accessToken, "guided-access");
    assert.equal(store.load()?.refreshToken, "guided-refresh");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
