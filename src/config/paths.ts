import os from "node:os";
import path from "node:path";

export interface PathOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export function getClaudeDesktopConfigPath(options: PathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();

  if (platform === "darwin") {
    return path.join(
      homeDir,
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json"
    );
  }

  if (platform === "win32") {
    const appData = env.APPDATA ?? path.join(homeDir, "AppData", "Roaming");
    return path.join(appData, "Claude", "claude_desktop_config.json");
  }

  const xdgConfig = env.XDG_CONFIG_HOME ?? path.join(homeDir, ".config");
  return path.join(xdgConfig, "Claude", "claude_desktop_config.json");
}

export function getLaudeDataDir(options: PathOptions = {}): string {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const explicit = env.LAUDE_DATA_DIR?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  return path.join(homeDir, ".config", "laude");
}
