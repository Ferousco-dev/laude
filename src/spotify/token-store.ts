import fs from "node:fs";
import path from "node:path";
import { ensurePrivateDir } from "../config/env.js";
import type { SpotifyTokens } from "./types.js";

export class TokenStore {
  constructor(private readonly tokenPath: string) {}

  load(): SpotifyTokens | null {
    if (!fs.existsSync(this.tokenPath)) return null;
    try {
      const raw = fs.readFileSync(this.tokenPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<SpotifyTokens>;
      if (
        typeof parsed.accessToken !== "string" ||
        typeof parsed.refreshToken !== "string" ||
        typeof parsed.expiresAt !== "number"
      ) {
        return null;
      }
      return {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        expiresAt: parsed.expiresAt,
        scope: typeof parsed.scope === "string" ? parsed.scope : ""
      };
    } catch {
      return null;
    }
  }

  save(tokens: SpotifyTokens): void {
    const dir = path.dirname(this.tokenPath);
    ensurePrivateDir(dir);

    const tempPath = `${this.tokenPath}.tmp.${process.pid}`;
    const payload = JSON.stringify(tokens, null, 2);
    fs.writeFileSync(tempPath, payload, { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(tempPath, 0o600);
    fs.renameSync(tempPath, this.tokenPath);
    fs.chmodSync(this.tokenPath, 0o600);
  }

  clear(): void {
    if (fs.existsSync(this.tokenPath)) {
      fs.unlinkSync(this.tokenPath);
    }
  }
}
