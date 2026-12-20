import { SecureStorage, type CredentialStorage } from "./auth/secure-storage.js";
import { ConfigManager } from "./config/config-manager.js";
import { loadConfig, type LaudeConfig } from "./config/env.js";
import { Logger } from "./config/logger.js";
import { LaudeDatabase } from "./db/database.js";
import { ContextEngine } from "./engines/context.js";
import { MusicIntelligenceEngine } from "./engines/music-intelligence.js";
import { PlaybackEngine } from "./engines/playback.js";
import { PreferenceEngine } from "./engines/preferences.js";
import { IntelligentQueueEngine } from "./engines/queue.js";
import { TransitionEngine } from "./engines/transition.js";
import { SpotifyClient } from "./spotify/client.js";
import { SpotifyAuthManager } from "./spotify/oauth.js";
import type { SpotifyProvider } from "./spotify/types.js";

export interface LaudeRuntime {
  config: LaudeConfig;
  configManager: ConfigManager;
  logger: Logger;
  database: LaudeDatabase;
  credentials: CredentialStorage;
  auth: SpotifyAuthManager;
  spotify: SpotifyProvider;
  preferences: PreferenceEngine;
  context: ContextEngine;
  playback: PlaybackEngine;
  musicIntelligence: MusicIntelligenceEngine;
  queue: IntelligentQueueEngine;
  transitions: TransitionEngine;
  shutdown(): void;
}

export function createLaudeRuntime(options: {
  config?: LaudeConfig;
  spotifyOverride?: SpotifyProvider;
  credentialsOverride?: CredentialStorage;
  delayImpl?: (ms: number) => Promise<void>;
} = {}): LaudeRuntime {
  const config = options.config ?? loadConfig();
  const configManager = new ConfigManager(config.dataDir);
  const logger = new Logger(config.logLevel);
  const database = new LaudeDatabase(config.dbPath);
  const credentials =
    options.credentialsOverride ??
    new SecureStorage(config.tokenPath, logger, {
      preferKeychain: options.spotifyOverride !== undefined ? false : undefined
    });
  const auth = new SpotifyAuthManager(
    config.spotifyClientId,
    config.oauthPort,
    credentials,
    logger
  );
  const spotify = options.spotifyOverride ?? new SpotifyClient(auth, logger);

  const preferences = new PreferenceEngine(database);
  const context = new ContextEngine(preferences);
  const playback = new PlaybackEngine(spotify, preferences, logger);
  const musicIntelligence = new MusicIntelligenceEngine(spotify, preferences, logger);
  const queue = new IntelligentQueueEngine(
    playback,
    musicIntelligence,
    context,
    preferences,
    logger
  );
  const transitions = new TransitionEngine(
    playback,
    musicIntelligence,
    queue,
    context,
    logger,
    options.delayImpl
  );

  return {
    config,
    configManager,
    logger,
    database,
    credentials,
    auth,
    spotify,
    preferences,
    context,
    playback,
    musicIntelligence,
    queue,
    transitions,
    shutdown(): void {
      transitions.cancelActiveRoutines();
      queue.stopMonitoring();
      database.close();
    }
  };
}
