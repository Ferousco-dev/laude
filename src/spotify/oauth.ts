import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { execFile } from "node:child_process";
import type { CredentialStorage } from "../auth/secure-storage.js";
import type { Logger } from "../config/logger.js";
import {
  renderConnectedPageHtml,
  renderErrorPageHtml,
  renderSetupPageHtml
} from "./setup-page.js";
import { LaudeError, type SpotifyTokens } from "./types.js";

export const SPOTIFY_SCOPES = [
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "user-read-recently-played",
  "user-top-read",
  "user-library-read",
  "user-library-modify",
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-private",
  "playlist-modify-public"
].join(" ");

const SPOTIFY_AUTH_URL = "https://accounts.spotify.com/authorize";
const SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";
const HTTP_TIMEOUT_MS = 15_000;
const AUTH_WAIT_TIMEOUT_MS = 180_000;

export function generatePkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(64).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function timingSafeStateEqual(expected: string, received: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const receivedBuf = Buffer.from(received, "utf8");
  if (expectedBuf.length !== receivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export function buildAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(SPOTIFY_AUTH_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("scope", SPOTIFY_SCOPES);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("code_challenge", params.codeChallenge);
  return url.toString();
}

export function openSpotifyUrl(url: string): void {
  const parsed = new URL(url);
  const isSpotifyHttps =
    parsed.protocol === "https:" && parsed.hostname === "accounts.spotify.com";
  const isLocalSetup =
    parsed.protocol === "http:" &&
    parsed.hostname === "127.0.0.1" &&
    parsed.pathname === "/setup";

  if (!isSpotifyHttps && !isLocalSetup) {
    throw new LaudeError("oauth_failed", "Blocked an unexpected sign-in URL.");
  }

  // SEC-3: Use execFile without a shell so URL characters cannot execute commands.
  if (process.platform === "darwin") {
    execFile("open", [url], () => {});
  } else if (process.platform === "linux") {
    execFile("xdg-open", [url], () => {});
  } else if (process.platform === "win32") {
    execFile("rundll32", ["url.dll,FileProtocolHandler", url], () => {});
  }
}

interface SpotifyTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

export class SpotifyAuthManager {
  private refreshPromise: Promise<SpotifyTokens> | null = null;
  private clientId: string | null;

  constructor(
    clientId: string | null,
    private readonly oauthPort: number,
    private readonly tokenStore: Pick<CredentialStorage, "load" | "save" | "clear">,
    private readonly logger: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly authTimeoutMs: number = AUTH_WAIT_TIMEOUT_MS
  ) {
    this.clientId = clientId;
  }

  setClientId(clientId: string): void {
    this.clientId = clientId.trim() || null;
  }

  getClientId(): string | null {
    return this.clientId;
  }

  getRedirectUri(assignedPort?: number): string {
    const port = assignedPort ?? this.oauthPort;
    if (port === 0) {
      return "http://127.0.0.1:<dynamic-port>/callback";
    }
    return `http://127.0.0.1:${port}/callback`;
  }

  hasTokens(): boolean {
    return this.tokenStore.load() !== null;
  }

  disconnect(): void {
    this.tokenStore.clear();
    this.logger.info("spotify_disconnected");
  }

  async getValidAccessToken(): Promise<string> {
    const tokens = this.tokenStore.load();
    if (!tokens) {
      throw new LaudeError(
        "not_authenticated",
        "Spotify is not connected yet. Run 'npx -y laude-mcp connect' or ask Claude to connect Spotify."
      );
    }

    const refreshBufferMs = 60_000;
    if (Date.now() + refreshBufferMs < tokens.expiresAt) {
      return tokens.accessToken;
    }

    const refreshed = await this.refreshAccessToken(tokens);
    return refreshed.accessToken;
  }

  async forceRefresh(): Promise<string> {
    const tokens = this.tokenStore.load();
    if (!tokens) {
      throw new LaudeError(
        "not_authenticated",
        "Spotify is not connected yet. Run 'npx -y laude-mcp connect' or ask Claude to connect Spotify."
      );
    }
    const refreshed = await this.refreshAccessToken(tokens);
    return refreshed.accessToken;
  }

  private async refreshAccessToken(current: SpotifyTokens): Promise<SpotifyTokens> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    if (!this.clientId) {
      throw new LaudeError(
        "not_authenticated",
        "SPOTIFY_CLIENT_ID is missing. Set it with 'npx -y laude-mcp connect --client-id YOUR_ID' or in your environment."
      );
    }

    const clientId = this.clientId;
    this.refreshPromise = (async () => {
      try {
        const body = new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: current.refreshToken,
          client_id: clientId
        });

        let response: Response;
        try {
          response = await this.fetchImpl(SPOTIFY_TOKEN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
          });
        } catch (err) {
          this.logger.error("spotify_token_refresh_network_error", { err });
          throw new LaudeError(
            "spotify_unavailable",
            "Could not reach Spotify to refresh your session. Check your internet connection and try again."
          );
        }

        if (!response.ok) {
          this.logger.warn("spotify_token_refresh_failed", { status: response.status });
          throw new LaudeError(
            "not_authenticated",
            "Your Spotify session expired. Run 'npx -y laude-mcp connect' or ask Claude to reconnect Spotify."
          );
        }

        const data = (await response.json()) as SpotifyTokenResponse;
        if (!data.access_token || typeof data.expires_in !== "number") {
          throw new LaudeError(
            "oauth_failed",
            "Spotify returned an unexpected token response. Try connecting again."
          );
        }

        const updated: SpotifyTokens = {
          accessToken: data.access_token,
          refreshToken: data.refresh_token ?? current.refreshToken,
          expiresAt: Date.now() + data.expires_in * 1000,
          scope: data.scope ?? current.scope
        };
        this.tokenStore.save(updated);
        this.logger.info("spotify_token_refreshed");
        return updated;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  async runInteractiveAuth(
    onAuthUrl?: (url: string, redirectUri: string) => void
  ): Promise<SpotifyTokens> {
    if (!this.clientId) {
      throw new LaudeError(
        "oauth_failed",
        "SPOTIFY_CLIENT_ID is missing. Pass it with --client-id or set SPOTIFY_CLIENT_ID before connecting."
      );
    }

    const clientId = this.clientId;
    const { verifier, challenge } = generatePkcePair();
    const expectedState = crypto.randomBytes(24).toString("base64url");

    const { code, redirectUri } = await this.waitForCallbackCode(expectedState, (assignedPort) => {
      const dynamicRedirectUri = `http://127.0.0.1:${assignedPort}/callback`;
      const authUrl = buildAuthorizeUrl({
        clientId,
        redirectUri: dynamicRedirectUri,
        state: expectedState,
        codeChallenge: challenge
      });
      if (onAuthUrl) {
        onAuthUrl(authUrl, dynamicRedirectUri);
      } else {
        openSpotifyUrl(authUrl);
      }
    });

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier
    });

    let response: Response;
    try {
      response = await this.fetchImpl(SPOTIFY_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
      });
    } catch (err) {
      this.logger.error("spotify_code_exchange_network_error", { err });
      throw new LaudeError(
        "spotify_unavailable",
        "Could not reach Spotify to finish sign-in. Check your internet connection and try again."
      );
    }

    if (!response.ok) {
      this.logger.error("spotify_code_exchange_failed", { status: response.status });
      throw new LaudeError(
        "oauth_failed",
        "Could not complete Spotify sign-in. Check your SPOTIFY_CLIENT_ID and redirect URI, then try again."
      );
    }

    const data = (await response.json()) as SpotifyTokenResponse;
    if (!data.access_token || !data.refresh_token || typeof data.expires_in !== "number") {
      throw new LaudeError(
        "oauth_failed",
        "Spotify did not return complete sign-in tokens. Please try connecting again."
      );
    }

    const tokens: SpotifyTokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + data.expires_in * 1000,
      scope: data.scope ?? SPOTIFY_SCOPES
    };
    this.tokenStore.save(tokens);
    this.logger.info("spotify_auth_completed");
    return tokens;
  }

  async runGuidedSetupAndAuth(options: {
    onClientIdSaved: (clientId: string) => void;
    onSetupUrl?: (setupUrl: string, redirectUri: string) => void;
  }): Promise<{ tokens: SpotifyTokens; clientId: string; redirectUri: string }> {
    const { verifier, challenge } = generatePkcePair();
    const expectedState = crypto.randomBytes(24).toString("base64url");
    const setupToken = crypto.randomBytes(24).toString("base64url");

    const { code, redirectUri, clientId } = await this.waitForSetupAndCallback({
      expectedState,
      setupToken,
      codeChallenge: challenge,
      onClientIdSaved: options.onClientIdSaved,
      onListening: (assignedPort) => {
        const dynRedirect = `http://127.0.0.1:${assignedPort}/callback`;
        const setupUrl = `http://127.0.0.1:${assignedPort}/setup?t=${encodeURIComponent(setupToken)}`;
        if (options.onSetupUrl) {
          options.onSetupUrl(setupUrl, dynRedirect);
        } else {
          openSpotifyUrl(setupUrl);
        }
      }
    });

    this.clientId = clientId;
    const tokens = await this.exchangeAuthorizationCode({
      clientId,
      code,
      redirectUri,
      codeVerifier: verifier
    });
    return { tokens, clientId, redirectUri };
  }

  private async exchangeAuthorizationCode(params: {
    clientId: string;
    code: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<SpotifyTokens> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: params.redirectUri,
      client_id: params.clientId,
      code_verifier: params.codeVerifier
    });

    let response: Response;
    try {
      response = await this.fetchImpl(SPOTIFY_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
      });
    } catch (err) {
      this.logger.error("spotify_code_exchange_network_error", { err });
      throw new LaudeError(
        "spotify_unavailable",
        "Could not reach Spotify to finish sign-in. Check your internet connection and try again."
      );
    }

    if (!response.ok) {
      this.logger.error("spotify_code_exchange_failed", { status: response.status });
      throw new LaudeError(
        "oauth_failed",
        "Could not complete Spotify sign-in. Check your Spotify Client ID and Redirect URI, then try again."
      );
    }

    const data = (await response.json()) as SpotifyTokenResponse;
    if (!data.access_token || !data.refresh_token || typeof data.expires_in !== "number") {
      throw new LaudeError(
        "oauth_failed",
        "Spotify did not return complete sign-in tokens. Please try connecting again."
      );
    }

    const tokens: SpotifyTokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + data.expires_in * 1000,
      scope: data.scope ?? SPOTIFY_SCOPES
    };
    this.tokenStore.save(tokens);
    this.logger.info("spotify_auth_completed");
    return tokens;
  }

  private waitForSetupAndCallback(params: {
    expectedState: string;
    setupToken: string;
    codeChallenge: string;
    onClientIdSaved: (clientId: string) => void;
    onListening: (assignedPort: number) => void;
  }): Promise<{ code: string; redirectUri: string; clientId: string }> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let assignedPort = this.oauthPort;
      let submittedClientId: string | null = null;

      const finish = (
        err: Error | null,
        result?: { code: string; redirectUri: string; clientId: string }
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        server.close();
        if (err) reject(err);
        else if (result) resolve(result);
      };

      const buildSecurityHeaders = (nonce?: string) => ({
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": [
          "default-src 'none'",
          "img-src data:",
          "style-src 'unsafe-inline'",
          nonce ? `script-src 'nonce-${nonce}'` : "script-src 'none'",
          "form-action 'self' https://accounts.spotify.com"
        ].join("; ")
      });

      const server = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${assignedPort}`);
        const redirectUri = `http://127.0.0.1:${assignedPort}/callback`;

        if (req.method === "GET" && reqUrl.pathname === "/setup") {
          const token = reqUrl.searchParams.get("t") ?? "";
          if (!timingSafeStateEqual(params.setupToken, token)) {
            res.writeHead(403, buildSecurityHeaders());
            res.end(
              renderErrorPageHtml(
                "Invalid setup link",
                "Start setup again from Claude Desktop or run 'npx -y laude-mcp connect'."
              )
            );
            return;
          }
          const nonce = crypto.randomBytes(16).toString("base64url");
          res.writeHead(200, buildSecurityHeaders(nonce));
          res.end(renderSetupPageHtml({ redirectUri, setupToken: params.setupToken, nonce }));
          return;
        }

        if (req.method === "POST" && reqUrl.pathname === "/setup") {
          const origin = req.headers.origin;
          const expectedOrigin = `http://127.0.0.1:${assignedPort}`;
          if (origin && origin !== expectedOrigin) {
            res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Origin mismatch.");
            return;
          }

          let rawBody = "";
          let tooLarge = false;
          req.on("data", (chunk: Buffer) => {
            rawBody += chunk.toString("utf8");
            if (rawBody.length > 4096) {
              tooLarge = true;
              req.destroy();
            }
          });

          req.on("end", () => {
            if (tooLarge) return;
            const form = new URLSearchParams(rawBody);
            const token = form.get("t") ?? "";
            if (!timingSafeStateEqual(params.setupToken, token)) {
              res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
              res.end("Invalid setup token.");
              return;
            }

            const clientId = (form.get("client_id") ?? "").trim();
            if (!/^[A-Za-z0-9]{16,64}$/.test(clientId)) {
              const nonce = crypto.randomBytes(16).toString("base64url");
              res.writeHead(400, buildSecurityHeaders(nonce));
              res.end(
                renderSetupPageHtml({
                  redirectUri,
                  setupToken: params.setupToken,
                  nonce,
                  errorMessage: "Paste the 32-character Client ID from your Spotify app Settings."
                })
              );
              return;
            }

            submittedClientId = clientId;
            params.onClientIdSaved(clientId);

            const authUrl = buildAuthorizeUrl({
              clientId,
              redirectUri,
              state: params.expectedState,
              codeChallenge: params.codeChallenge
            });
            res.writeHead(303, { Location: authUrl, "Cache-Control": "no-store" });
            res.end();
          });
          return;
        }

        if (req.method === "GET" && reqUrl.pathname === "/callback") {
          const errorParam = reqUrl.searchParams.get("error");
          const stateParam = reqUrl.searchParams.get("state") ?? "";
          const codeParam = reqUrl.searchParams.get("code");

          if (errorParam) {
            res.writeHead(400, buildSecurityHeaders());
            res.end(
              renderErrorPageHtml(
                "Sign-in cancelled",
                "Spotify access was not granted. Try again whenever you are ready."
              )
            );
            finish(new LaudeError("oauth_failed", "Spotify sign-in was cancelled. Try connecting again when ready."));
            return;
          }

          if (!submittedClientId || !timingSafeStateEqual(params.expectedState, stateParam) || !codeParam) {
            res.writeHead(400, buildSecurityHeaders());
            res.end(
              renderErrorPageHtml(
                "Sign-in could not be verified",
                "The session check did not match. Start connecting again."
              )
            );
            finish(new LaudeError("oauth_failed", "Spotify sign-in state did not match. Try connecting again."));
            return;
          }

          res.writeHead(200, buildSecurityHeaders());
          res.end(renderConnectedPageHtml());
          finish(null, { code: codeParam, redirectUri, clientId: submittedClientId });
          return;
        }

        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found.");
      });

      const timeout = setTimeout(() => {
        finish(new LaudeError("oauth_failed", "Spotify setup timed out. Try connecting again."));
      }, this.authTimeoutMs);

      server.on("error", () => {
        finish(
          new LaudeError(
            "oauth_failed",
            "Could not start the local Spotify setup page on 127.0.0.1. Check if the port is busy and try again."
          )
        );
      });

      server.listen(this.oauthPort, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo | null;
        if (!addr || typeof addr.port !== "number") {
          finish(new LaudeError("oauth_failed", "Could not determine the assigned local port."));
          return;
        }
        assignedPort = addr.port;
        params.onListening(assignedPort);
      });
    });
  }

  private waitForCallbackCode(
    expectedState: string,
    onListening: (assignedPort: number) => void
  ): Promise<{ code: string; redirectUri: string }> {
    return new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
      let settled = false;
      let assignedPort = this.oauthPort;

      const finish = (err: Error | null, result?: { code: string; redirectUri: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        server.close();
        if (err) {
          reject(err);
        } else if (result) {
          resolve(result);
        }
      };

      const callbackHeaders = {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'"
      };

      const server = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${assignedPort}`);
        if (reqUrl.pathname !== "/callback") {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found.");
          return;
        }

        const errorParam = reqUrl.searchParams.get("error");
        const stateParam = reqUrl.searchParams.get("state") ?? "";
        const codeParam = reqUrl.searchParams.get("code");

        if (errorParam) {
          res.writeHead(400, callbackHeaders);
          res.end(
            renderErrorPageHtml(
              "Sign-in cancelled",
              "Spotify access was not granted. Try again whenever you are ready."
            )
          );
          finish(new LaudeError("oauth_failed", "Spotify sign-in was cancelled. Try connecting again when ready."));
          return;
        }

        if (!timingSafeStateEqual(expectedState, stateParam) || !codeParam) {
          res.writeHead(400, callbackHeaders);
          res.end(
            renderErrorPageHtml(
              "Sign-in could not be verified",
              "The session check did not match. Start connecting again."
            )
          );
          finish(new LaudeError("oauth_failed", "Spotify sign-in state did not match. Try connecting again."));
          return;
        }

        res.writeHead(200, callbackHeaders);
        res.end(renderConnectedPageHtml());
        finish(null, {
          code: codeParam,
          redirectUri: `http://127.0.0.1:${assignedPort}/callback`
        });
      });

      const timeout = setTimeout(() => {
        finish(new LaudeError("oauth_failed", "Spotify sign-in timed out. Try connecting again."));
      }, this.authTimeoutMs);

      server.on("error", () => {
        finish(
          new LaudeError(
            "oauth_failed",
            "Could not start the local Spotify callback server on 127.0.0.1. Check if the port is busy and try again."
          )
        );
      });

      server.listen(this.oauthPort, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo | null;
        if (!addr || typeof addr.port !== "number") {
          finish(new LaudeError("oauth_failed", "Could not determine the assigned local callback port."));
          return;
        }
        assignedPort = addr.port;
        onListening(assignedPort);
      });
    });
  }
}
