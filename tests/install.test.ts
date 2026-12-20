import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkClaudeDesktopInstallation,
  installForClaudeDesktop
} from "../src/cli/install.js";
import { ConfigManager } from "../src/config/config-manager.js";

test("installForClaudeDesktop creates new config when missing and registers npx -y laude", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-install-new-"));
  const configPath = path.join(tempDir, "Claude", "claude_desktop_config.json");
  const dataDir = path.join(tempDir, "laude-data");

  try {
    const result = installForClaudeDesktop({
      configPath,
      dataDir,
      spotifyClientId: "client-id-123456"
    });

    assert.equal(result.createdNewFile, true);
    assert.equal(result.backupPath, null);
    assert.deepEqual(result.preservedServers, []);
    assert.equal(result.clientIdSaved, true);

    const written = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
      mcpServers: { laude: { command: string; args: string[] } };
    };
    assert.equal(written.mcpServers.laude.command, "npx");
    assert.deepEqual(written.mcpServers.laude.args, ["-y", "laude-mcp@latest"]);

    const persisted = new ConfigManager(dataDir).read();
    assert.equal(persisted.spotifyClientId, "client-id-123456");

    const status = checkClaudeDesktopInstallation(configPath);
    assert.equal(status.laudeRegistered, true);
    assert.equal(status.otherServersCount, 0);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("installForClaudeDesktop preserves existing MCP servers, top-level keys, and creates a backup", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-install-existing-"));
  const configPath = path.join(tempDir, "claude_desktop_config.json");

  try {
    const original = {
      globalShortcut: "Cmd+Shift+L",
      mcpServers: {
        filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem"] },
        github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] }
      }
    };
    fs.writeFileSync(configPath, JSON.stringify(original, null, 2), "utf8");

    const result = installForClaudeDesktop({ configPath });
    assert.equal(result.createdNewFile, false);
    assert.ok(result.backupPath && fs.existsSync(result.backupPath));
    assert.deepEqual(result.preservedServers.sort(), ["filesystem", "github"]);

    const updated = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
      globalShortcut: string;
      mcpServers: Record<string, unknown>;
    };
    assert.equal(updated.globalShortcut, "Cmd+Shift+L");
    assert.ok(updated.mcpServers.filesystem);
    assert.ok(updated.mcpServers.github);
    assert.ok(updated.mcpServers.laude);

    const status = checkClaudeDesktopInstallation(configPath);
    assert.equal(status.laudeRegistered, true);
    assert.equal(status.otherServersCount, 2);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("installForClaudeDesktop refuses to overwrite invalid JSON config files", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-install-invalid-"));
  const configPath = path.join(tempDir, "claude_desktop_config.json");

  try {
    const brokenContent = "{ this is not valid json";
    fs.writeFileSync(configPath, brokenContent, "utf8");

    assert.throws(
      () => installForClaudeDesktop({ configPath }),
      /invalid JSON/i
    );

    // Original file must remain completely untouched.
    assert.equal(fs.readFileSync(configPath, "utf8"), brokenContent);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

import { checkForUpdate, isNewerVersion } from "../src/cli/update.js";

test("isNewerVersion compares semver versions and checkForUpdate detects newer npm releases", async () => {
  assert.equal(isNewerVersion("0.1.0", "0.1.1"), true);
  assert.equal(isNewerVersion("0.1.1", "0.2.0"), true);
  assert.equal(isNewerVersion("0.1.1", "0.1.1"), false);
  assert.equal(isNewerVersion("0.2.0", "0.1.9"), false);

  const result = await checkForUpdate(async () =>
    new Response(JSON.stringify({ version: "9.9.9" }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    })
  );
  assert.equal(result.updateAvailable, true);
  assert.equal(result.latestVersion, "9.9.9");
});
