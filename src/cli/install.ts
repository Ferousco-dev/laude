import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ConfigManager } from "../config/config-manager.js";
import { getClaudeDesktopConfigPath } from "../config/paths.js";
import { LaudeError } from "../spotify/types.js";

export interface ClaudeDesktopMcpEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface InstallResult {
  configPath: string;
  backupPath: string | null;
  createdNewFile: boolean;
  preservedServers: string[];
  laudeEntry: ClaudeDesktopMcpEntry;
  clientIdSaved: boolean;
}

export interface ClaudeInstallStatus {
  configPath: string;
  configExists: boolean;
  laudeRegistered: boolean;
  otherServersCount: number;
}

export function checkClaudeDesktopInstallation(configPath?: string): ClaudeInstallStatus {
  const resolvedPath = configPath ?? getClaudeDesktopConfigPath();
  if (!fs.existsSync(resolvedPath)) {
    return {
      configPath: resolvedPath,
      configExists: false,
      laudeRegistered: false,
      otherServersCount: 0
    };
  }

  try {
    const raw = fs.readFileSync(resolvedPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const servers =
      parsed && typeof parsed.mcpServers === "object" && parsed.mcpServers !== null
        ? (parsed.mcpServers as Record<string, unknown>)
        : {};
    const keys = Object.keys(servers);
    const laudeRegistered = keys.includes("laude");
    return {
      configPath: resolvedPath,
      configExists: true,
      laudeRegistered,
      otherServersCount: laudeRegistered ? keys.length - 1 : keys.length
    };
  } catch {
    return {
      configPath: resolvedPath,
      configExists: true,
      laudeRegistered: false,
      otherServersCount: 0
    };
  }
}

export function installForClaudeDesktop(options: {
  configPath?: string;
  dataDir?: string;
  spotifyClientId?: string;
  command?: string;
  args?: string[];
} = {}): InstallResult {
  const configPath = options.configPath ?? getClaudeDesktopConfigPath();
  const configDir = path.dirname(configPath);
  const exists = fs.existsSync(configPath);

  let rootConfig: Record<string, unknown> = {};
  let backupPath: string | null = null;

  if (exists) {
    const raw = fs.readFileSync(configPath, "utf8").trim();
    if (raw.length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new LaudeError(
          "invalid_input",
          `Your existing Claude Desktop config at ${configPath} has invalid JSON. Fix it first so Laude does not overwrite your settings.`
        );
      }

      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new LaudeError(
          "invalid_input",
          `Your existing Claude Desktop config at ${configPath} is not a JSON object. Fix it first so Laude does not overwrite your settings.`
        );
      }
      rootConfig = parsed as Record<string, unknown>;
    }

    backupPath = `${configPath}.backup.${Date.now()}`;
    fs.copyFileSync(configPath, backupPath);
  }

  let existingServers: Record<string, unknown> = {};
  if (rootConfig.mcpServers !== undefined) {
    if (
      typeof rootConfig.mcpServers !== "object" ||
      rootConfig.mcpServers === null ||
      Array.isArray(rootConfig.mcpServers)
    ) {
      throw new LaudeError(
        "invalid_input",
        `The "mcpServers" field in ${configPath} is not an object. Fix it first so Laude does not overwrite your settings.`
      );
    }
    existingServers = { ...(rootConfig.mcpServers as Record<string, unknown>) };
  }

  const preservedServers = Object.keys(existingServers).filter((name) => name !== "laude");

  const laudeEntry: ClaudeDesktopMcpEntry = {
    command: options.command ?? "npx",
    args: options.args ?? ["-y", "laude-mcp@latest"]
  };

  let clientIdSaved = false;
  if (options.spotifyClientId && options.spotifyClientId.trim() !== "" && options.dataDir) {
    new ConfigManager(options.dataDir).update({
      spotifyClientId: options.spotifyClientId.trim()
    });
    clientIdSaved = true;
  }

  const nextConfig: Record<string, unknown> = {
    ...rootConfig,
    mcpServers: {
      ...existingServers,
      laude: laudeEntry
    }
  };

  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true });
  }

  const tempPath = `${configPath}.tmp.${process.pid}`;
  fs.writeFileSync(tempPath, JSON.stringify(nextConfig, null, 2) + "\n", "utf8");
  fs.renameSync(tempPath, configPath);

  return {
    configPath,
    backupPath,
    createdNewFile: !exists,
    preservedServers,
    laudeEntry,
    clientIdSaved
  };
}

export function verifyMcpServerStartup(
  cliEntryPath: string,
  dataDir: string
): Promise<{ ok: boolean; toolCount: number; error?: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliEntryPath, "serve"], {
      env: {
        ...process.env,
        LAUDE_DATA_DIR: dataDir,
        LAUDE_LOG_LEVEL: "error"
      },
      stdio: ["pipe", "pipe", "pipe"]
    });

    let stdoutBuffer = "";
    let settled = false;

    const finish = (result: { ok: boolean; toolCount: number; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.kill("SIGTERM");
      resolve(result);
    };

    const timeout = setTimeout(() => {
      finish({ ok: false, toolCount: 0, error: "MCP server did not respond within 5 seconds." });
    }, 5_000);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      const lines = stdoutBuffer.split("\n");
      stdoutBuffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as {
            id?: number;
            result?: { tools?: Array<{ name: string }> };
          };
          if (msg.id === 2 && Array.isArray(msg.result?.tools)) {
            finish({ ok: true, toolCount: msg.result.tools.length });
          }
        } catch {
          // Ignore partial or non-JSON lines.
        }
      }
    });

    child.on("error", () => {
      finish({ ok: false, toolCount: 0, error: "Could not spawn the Laude MCP server." });
    });

    const initMsg = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "laude-install-verify", version: "0.1.0" }
      }
    });
    const initializedNotification = JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized"
    });
    const listToolsMsg = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list"
    });

    child.stdin.write(`${initMsg}\n${initializedNotification}\n${listToolsMsg}\n`);
  });
}
