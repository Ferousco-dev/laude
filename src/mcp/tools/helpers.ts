import type { LaudeRuntime } from "../../runtime.js";
import { LaudeError, type SpotifyTrack } from "../../spotify/types.js";

export function formatTrack(track: SpotifyTrack): string {
  return `${track.name} by ${track.artists.join(", ")}`;
}

export function okResult(payload: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ ok: true, ...payload }, null, 2) }]
  };
}

export function errorResult(err: unknown, runtime: LaudeRuntime, toolName: string) {
  if (err instanceof LaudeError) {
    runtime.logger.warn("mcp_tool_error", { toolName, code: err.code });
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ ok: false, error: err.code, message: err.userMessage }, null, 2)
        }
      ]
    };
  }

  runtime.logger.error("mcp_tool_unexpected_error", { toolName, err });
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            ok: false,
            error: "internal_error",
            message: "Something went wrong while talking to Laude. Try again in a moment."
          },
          null,
          2
        )
      }
    ]
  };
}
