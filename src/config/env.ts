import fs from "node:fs";
import path from "node:path";
import { ConfigManager } from "./config-manager.js";
import { getLaudeDataDir } from "./paths.js";

export type LogLevel = "error" | "warn" | "info" | "debug";

export interface LaudeConfig {
  spotifyClientId: string | null;
  oauthPort: number;
  dataDir: string;
  dbPath: string;
  tokenPath: string;
  logLevel: LogLevel;
}

const VALID_LOG_LEVELS = new Set<LogLevel>(["error", "warn", "info", "debug"]);

function parseDotEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const result: Record<string, string> = {};
  const content = fs.readFileSync(filePath, "utf8");

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) {
      result[key] = value;
    }
  }
  return result;
}

export function ensurePrivateDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
  fs.chmodSync(dirPath, 0o700);
}

export function loadConfig(
  overrides: { env?: NodeJS.ProcessEnv; cwd?: string } = {}
): LaudeConfig {
  const cwd = overrides.cwd ?? process.cwd();
  const dotEnv = parseDotEnvFile(path.join(cwd, ".env"));
  const env = overrides.env ?? process.env;

  const get = (key: string): string | undefined => {
    const fromEnv = env[key];
    if (fromEnv !== undefined && fromEnv.trim() !== "") return fromEnv.trim();
    const fromDotEnv = dotEnv[key];
    if (fromDotEnv !== undefined && fromDotEnv.trim() !== "") return fromDotEnv.trim();
    return undefined;
  };

  const rawDataDir = get("LAUDE_DATA_DIR");
  const dataDir = rawDataDir
    ? path.resolve(rawDataDir)
    : getLaudeDataDir({ env });

  const persisted = new ConfigManager(dataDir).read();

  const rawPort = get("LAUDE_OAUTH_PORT");
  let oauthPort = persisted.oauthPort ?? 0;
  if (rawPort !== undefined) {
    const parsed = Number.parseInt(rawPort, 10);
    if (!Number.isInteger(parsed) || (parsed !== 0 && (parsed < 1024 || parsed > 65535))) {
      throw new Error("LAUDE_OAUTH_PORT must be 0 (dynamic) or an integer between 1024 and 65535.");
    }
    oauthPort = parsed;
  }

  const rawLogLevel = (get("LAUDE_LOG_LEVEL") ?? "info").toLowerCase();
  const logLevel: LogLevel = VALID_LOG_LEVELS.has(rawLogLevel as LogLevel)
    ? (rawLogLevel as LogLevel)
    : "info";

  const spotifyClientId = get("SPOTIFY_CLIENT_ID") ?? persisted.spotifyClientId ?? null;

  return {
    spotifyClientId,
    oauthPort,
    dataDir,
    dbPath: path.join(dataDir, "laude.db"),
    tokenPath: path.join(dataDir, "tokens.json"),
    logLevel
  };
}
