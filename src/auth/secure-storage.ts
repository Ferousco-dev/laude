import { execFileSync } from "node:child_process";
import type { Logger } from "../config/logger.js";
import { TokenStore } from "../spotify/token-store.js";
import type { SpotifyTokens } from "../spotify/types.js";

export type StorageBackend = "macos_keychain" | "file";

export interface CredentialStorage {
  readonly backend: StorageBackend;
  load(): SpotifyTokens | null;
  save(tokens: SpotifyTokens): void;
  clear(): void;
}

const KEYCHAIN_SERVICE = "dev.laude.spotify";
const KEYCHAIN_ACCOUNT = "oauth-tokens";

function parseTokensJson(raw: string): SpotifyTokens | null {
  try {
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

export class FileCredentialStorage implements CredentialStorage {
  readonly backend: StorageBackend = "file";
  private readonly store: TokenStore;

  constructor(tokenPath: string) {
    this.store = new TokenStore(tokenPath);
  }

  load(): SpotifyTokens | null {
    return this.store.load();
  }

  save(tokens: SpotifyTokens): void {
    this.store.save(tokens);
  }

  clear(): void {
    this.store.clear();
  }
}

export class MacOsKeychainStorage implements CredentialStorage {
  readonly backend: StorageBackend = "macos_keychain";

  constructor(
    private readonly service = KEYCHAIN_SERVICE,
    private readonly account = KEYCHAIN_ACCOUNT
  ) {}

  load(): SpotifyTokens | null {
    try {
      const output = execFileSync(
        "security",
        ["find-generic-password", "-s", this.service, "-a", this.account, "-w"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }
      ).trim();
      return parseTokensJson(output);
    } catch {
      return null;
    }
  }

  save(tokens: SpotifyTokens): void {
    const payload = JSON.stringify(tokens);
    // SEC-1: Use execFileSync with argument array (no shell) so token content is never interpreted.
    execFileSync(
      "security",
      ["add-generic-password", "-U", "-s", this.service, "-a", this.account, "-w", payload],
      { stdio: ["ignore", "ignore", "ignore"], timeout: 5_000 }
    );
  }

  clear(): void {
    try {
      execFileSync(
        "security",
        ["delete-generic-password", "-s", this.service, "-a", this.account],
        { stdio: ["ignore", "ignore", "ignore"], timeout: 5_000 }
      );
    } catch {
      // Entry may not exist; clearing is idempotent.
    }
  }
}

export class SecureStorage implements CredentialStorage {
  private activeBackend: StorageBackend;
  private readonly keychain: MacOsKeychainStorage | null;
  private readonly fileStore: FileCredentialStorage;

  constructor(
    tokenPath: string,
    private readonly logger: Logger,
    options: { preferKeychain?: boolean } = {}
  ) {
    const envBackend = process.env.LAUDE_STORAGE_BACKEND?.trim().toLowerCase();
    const useKeychain =
      (options.preferKeychain ?? (process.platform === "darwin" && envBackend !== "file")) &&
      process.platform === "darwin";

    this.fileStore = new FileCredentialStorage(tokenPath);
    this.keychain = useKeychain ? new MacOsKeychainStorage() : null;
    this.activeBackend = this.keychain ? "macos_keychain" : "file";
  }

  get backend(): StorageBackend {
    return this.activeBackend;
  }

  load(): SpotifyTokens | null {
    if (this.keychain) {
      const fromKeychain = this.keychain.load();
      if (fromKeychain) {
        this.activeBackend = "macos_keychain";
        return fromKeychain;
      }
    }
    return this.fileStore.load();
  }

  save(tokens: SpotifyTokens): void {
    if (this.keychain) {
      try {
        this.keychain.save(tokens);
        this.activeBackend = "macos_keychain";
        // Remove any legacy plaintext fallback file when Keychain succeeds.
        this.fileStore.clear();
        return;
      } catch (err) {
        this.logger.warn("keychain_save_fallback_to_file", { err });
      }
    }
    this.activeBackend = "file";
    this.fileStore.save(tokens);
  }

  clear(): void {
    if (this.keychain) {
      this.keychain.clear();
    }
    this.fileStore.clear();
  }
}
