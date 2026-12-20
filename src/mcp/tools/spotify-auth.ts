import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { checkClaudeDesktopInstallation } from "../../cli/install.js";
import type { LaudeRuntime } from "../../runtime.js";
import { openSpotifyUrl } from "../../spotify/oauth.js";
import { errorResult, okResult } from "./helpers.js";

export function registerSpotifyAuthTools(server: McpServer, runtime: LaudeRuntime): void {
  server.registerTool(
    "laude_connect_spotify",
    {
      description:
        "Connect the user's Spotify account to Laude using Spotify OAuth PKCE. Opens the browser for Spotify sign-in, waits for approval, and stores credentials securely.",
      inputSchema: {
        clientId: z
          .string()
          .min(10)
          .max(128)
          .optional()
          .describe("Optional Spotify Developer App Client ID to save locally before connecting."),
        forceReconnect: z
          .boolean()
          .optional()
          .describe("Set true to re-run Spotify sign-in even if already connected.")
      }
    },
    async (args) => {
      try {
        if (args.clientId) {
          runtime.configManager.update({ spotifyClientId: args.clientId });
          runtime.auth.setClientId(args.clientId);
        }

        if (!args.forceReconnect && runtime.auth.hasTokens()) {
          return okResult({
            connected: true,
            alreadyConnected: true,
            credentialStorage: runtime.credentials.backend,
            message: "Spotify is already connected to Laude."
          });
        }

        if (!runtime.auth.getClientId()) {
          let setupLink = "";
          await runtime.auth.runGuidedSetupAndAuth({
            onClientIdSaved: (clientId) => {
              runtime.configManager.update({ spotifyClientId: clientId });
              runtime.auth.setClientId(clientId);
            },
            onSetupUrl: (url) => {
              setupLink = url;
              openSpotifyUrl(url);
            }
          });

          return okResult({
            connected: true,
            credentialStorage: runtime.credentials.backend,
            setupLinkOpened: Boolean(setupLink),
            message:
              "Spotify is now connected to Laude and your Client ID is saved locally. Ask the user about their favorite genres or artists."
          });
        }

        let openedUrl = "";
        await runtime.auth.runInteractiveAuth((url) => {
          openedUrl = url;
          openSpotifyUrl(url);
        });

        return okResult({
          connected: true,
          credentialStorage: runtime.credentials.backend,
          authUrlOpened: Boolean(openedUrl),
          message: "Spotify is now connected to Laude. You are ready to control your music."
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_connect_spotify");
      }
    }
  );

  server.registerTool(
    "laude_disconnect_spotify",
    {
      description:
        "Disconnect Spotify from Laude and delete stored OAuth tokens from Keychain and local storage.",
      inputSchema: {}
    },
    async () => {
      try {
        runtime.transitions.cancelActiveRoutines();
        runtime.queue.stopMonitoring();
        runtime.auth.disconnect();
        return okResult({
          connected: false,
          message: "Spotify has been disconnected and your saved tokens were removed."
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_disconnect_spotify");
      }
    }
  );

  server.registerTool(
    "laude_get_connection_status",
    {
      description:
        "Check whether Spotify is connected to Laude, whether a Spotify Client ID is configured, how credentials are stored, and whether a Spotify device is active.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {}
    },
    async () => {
      try {
        const connected = runtime.auth.hasTokens();
        const clientIdConfigured = Boolean(runtime.auth.getClientId());
        const claudeDesktop = checkClaudeDesktopInstallation();

        let activeDeviceName: string | null = null;
        if (connected) {
          try {
            const devices = await runtime.playback.getDevices();
            const active = devices.find((d) => d.isActive) ?? devices[0] ?? null;
            activeDeviceName = active ? active.name : null;
          } catch {
            // Device lookup is best-effort for status reporting.
          }
        }

        return okResult({
          connected,
          clientIdConfigured,
          credentialStorage: runtime.credentials.backend,
          oauthCallback: runtime.auth.getRedirectUri(),
          activeDeviceName,
          claudeDesktopRegistered: claudeDesktop.laudeRegistered,
          message: connected
            ? "Spotify is connected to Laude."
            : "Spotify is not connected yet. Call laude_connect_spotify when the user wants to connect."
        });
      } catch (err) {
        return errorResult(err, runtime, "laude_get_connection_status");
      }
    }
  );
}
