import fs from "node:fs";
import path from "node:path";
import { ensurePrivateDir } from "./env.js";

export interface PersistedLaudeConfig {
  spotifyClientId?: string;
  oauthPort?: number;
}

export class ConfigManager {
  readonly configPath: string;

  constructor(dataDir: string) {
    this.configPath = path.join(dataDir, "config.json");
  }

  read(): PersistedLaudeConfig {
    if (!fs.existsSync(this.configPath)) return {};
    try {
      const raw = fs.readFileSync(this.configPath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const result: PersistedLaudeConfig = {};
      if (typeof parsed.spotifyClientId === "string" && parsed.spotifyClientId.trim() !== "") {
        result.spotifyClientId = parsed.spotifyClientId.trim();
      }
      if (
        typeof parsed.oauthPort === "number" &&
        Number.isInteger(parsed.oauthPort) &&
        (parsed.oauthPort === 0 || (parsed.oauthPort >= 1024 && parsed.oauthPort <= 65535))
      ) {
        result.oauthPort = parsed.oauthPort;
      }
      return result;
    } catch {
      return {};
    }
  }

  update(patch: Partial<PersistedLaudeConfig>): PersistedLaudeConfig {
    const current = this.read();
    const next: PersistedLaudeConfig = { ...current };

    if (patch.spotifyClientId !== undefined) {
      const trimmed = patch.spotifyClientId.trim();
      if (trimmed) {
        next.spotifyClientId = trimmed;
      } else {
        delete next.spotifyClientId;
      }
    }

    if (patch.oauthPort !== undefined) {
      next.oauthPort = patch.oauthPort;
    }

    ensurePrivateDir(path.dirname(this.configPath));
    const tempPath = `${this.configPath}.tmp.${process.pid}`;
    fs.writeFileSync(tempPath, JSON.stringify(next, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600
    });
    fs.chmodSync(tempPath, 0o600);
    fs.renameSync(tempPath, this.configPath);
    fs.chmodSync(this.configPath, 0o600);
    return next;
  }
}
