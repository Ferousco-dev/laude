import type { Logger } from "../config/logger.js";
import type { SpotifyTrack } from "../spotify/types.js";
import type { ActiveVibe, ContextEngine } from "./context.js";
import type { MusicIntelligenceEngine } from "./music-intelligence.js";
import type { PlaybackEngine } from "./playback.js";
import type { PreferenceEngine } from "./preferences.js";

export interface QueueStatus {
  vibe: string;
  moodActive: boolean;
  monitoring: boolean;
  managedUpcoming: SpotifyTrack[];
  minQueueSize: number;
  consecutiveSkips: number;
}

export class IntelligentQueueEngine {
  private readonly minQueueSize: number;
  private readonly pollIntervalMs: number;
  private readonly managedUpcoming: SpotifyTrack[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private refillInFlight: Promise<SpotifyTrack[]> | null = null;
  private lastObservedTrackId: string | null = null;
  private consecutiveSkips = 0;
  private moodActive = false;

  constructor(
    private readonly playback: PlaybackEngine,
    private readonly musicIntelligence: MusicIntelligenceEngine,
    private readonly context: ContextEngine,
    private readonly preferences: PreferenceEngine,
    private readonly logger: Logger,
    options: { minQueueSize?: number; pollIntervalMs?: number } = {}
  ) {
    this.minQueueSize = options.minQueueSize ?? 3;
    this.pollIntervalMs = options.pollIntervalMs ?? 20_000;
  }

  startMonitoring(): void {
    this.moodActive = true;
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch((err) => {
        this.logger.warn("queue_monitor_tick_failed", { err });
        this.ensureMonitorRunning();
      });
    }, this.pollIntervalMs);
    this.timer.unref();
    this.logger.info("queue_monitor_started", { pollIntervalMs: this.pollIntervalMs });
  }

  stopMonitoring(deactivateMood = true): void {
    if (deactivateMood) {
      this.moodActive = false;
    }
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    this.logger.info("queue_monitor_stopped", { moodActive: this.moodActive });
  }

  ensureMonitorRunning(): boolean {
    if (!this.moodActive || this.timer !== null) {
      return false;
    }
    this.logger.warn("queue_monitor_restarted", { vibe: this.context.getCurrentMode() });
    this.startMonitoring();
    return true;
  }

  isMonitoring(): boolean {
    return this.timer !== null;
  }

  isMoodActive(): boolean {
    return this.moodActive;
  }

  getStatus(): QueueStatus {
    this.ensureMonitorRunning();
    return {
      vibe: this.context.getCurrentMode(),
      moodActive: this.moodActive,
      monitoring: this.isMonitoring(),
      managedUpcoming: [...this.managedUpcoming],
      minQueueSize: this.minQueueSize,
      consecutiveSkips: this.consecutiveSkips
    };
  }

  clearManagedQueue(): void {
    this.managedUpcoming.length = 0;
    this.consecutiveSkips = 0;
  }

  async handleUserSkip(vibe?: ActiveVibe): Promise<{
    adapted: boolean;
    addedTracks: SpotifyTrack[];
  }> {
    this.ensureMonitorRunning();
    const active = vibe ?? this.context.getActiveVibe();
    this.consecutiveSkips += 1;
    let adapted = false;
    if (this.consecutiveSkips >= 2) {
      this.musicIntelligence.rotateSeed(active);
      this.managedUpcoming.length = 0;
      this.consecutiveSkips = 0;
      adapted = true;
      this.logger.info("dj_adapted_after_skips", { vibe: active.name });
    }
    const addedTracks = await this.ensureQueueFilled(active, { forceAtLeastOne: true });
    return { adapted, addedTracks };
  }

  async tick(): Promise<SpotifyTrack[]> {
    this.ensureMonitorRunning();

    const state = await this.playback.getState();
    if (!state || !state.isPlaying) {
      return [];
    }

    const activeVibe = this.context.getActiveVibe();
    const currentTrack = state.track;
    if (currentTrack && state.progressMs >= 30_000) {
      this.consecutiveSkips = 0;
    }

    let trackChanged = false;
    if (currentTrack && currentTrack.id !== this.lastObservedTrackId) {
      trackChanged = this.lastObservedTrackId !== null;
      this.lastObservedTrackId = currentTrack.id;
      this.removeFromManaged(currentTrack.id);
      this.preferences.recordPlay({
        trackId: currentTrack.id,
        trackUri: currentTrack.uri,
        trackName: currentTrack.name,
        artistName: currentTrack.artists[0] ?? "Unknown Artist",
        mode: activeVibe.name,
        skipped: false
      });
    }

    const remainingMs =
      currentTrack && currentTrack.durationMs > 0
        ? Math.max(0, currentTrack.durationMs - state.progressMs)
        : Infinity;

    const needsRefill =
      trackChanged ||
      this.managedUpcoming.length < this.minQueueSize ||
      remainingMs < 45_000;

    if (!needsRefill) {
      return [];
    }

    return this.ensureQueueFilled(activeVibe, { forceAtLeastOne: trackChanged });
  }

  async ensureQueueFilled(
    vibe?: ActiveVibe,
    options: { forceAtLeastOne?: boolean } = {}
  ): Promise<SpotifyTrack[]> {
    this.ensureMonitorRunning();

    // PERF-2: Single-flight lock ensures overlapping monitor ticks never double-queue tracks.
    if (this.refillInFlight) {
      return this.refillInFlight;
    }

    const active = vibe ?? this.context.getActiveVibe();
    this.refillInFlight = this.doRefill(active, options.forceAtLeastOne ?? false).finally(() => {
      this.refillInFlight = null;
    });

    return this.refillInFlight;
  }

  private async doRefill(vibe: ActiveVibe, forceAtLeastOne: boolean): Promise<SpotifyTrack[]> {
    let spotifyQueueIds = new Set<string>();
    let currentTrackId: string | null = null;
    try {
      const liveQueue = await this.playback.getQueue();
      if (liveQueue.currentlyPlaying) {
        currentTrackId = liveQueue.currentlyPlaying.id;
      }
      spotifyQueueIds = new Set(liveQueue.queue.map((t) => t.id));
    } catch (err) {
      this.logger.debug("spotify_queue_read_failed", { err });
    }

    for (let i = this.managedUpcoming.length - 1; i >= 0; i -= 1) {
      const item = this.managedUpcoming[i];
      if (!item || item.id === currentTrackId) {
        this.managedUpcoming.splice(i, 1);
      }
    }

    let needed = Math.max(0, this.minQueueSize - this.managedUpcoming.length);
    if (needed === 0 && forceAtLeastOne) {
      needed = 1;
    }
    if (needed === 0) {
      return [];
    }

    const lastPlayedIds = this.preferences.getLastPlayedTrackIds();
    const excludeTrackIds = new Set<string>([
      ...spotifyQueueIds,
      ...lastPlayedIds,
      ...this.managedUpcoming.map((t) => t.id),
      ...(currentTrackId ? [currentTrackId] : [])
    ]);

    const selected = await this.musicIntelligence.selectTracks({
      vibe,
      count: needed,
      excludeTrackIds
    });

    const added: SpotifyTrack[] = [];
    for (const track of selected) {
      await this.playback.addToQueue(track);
      this.managedUpcoming.push(track);
      added.push(track);
    }

    if (added.length > 0) {
      this.logger.info("queue_refilled", { vibe: vibe.name, addedCount: added.length });
    }
    return added;
  }

  private removeFromManaged(trackId: string): void {
    const idx = this.managedUpcoming.findIndex((t) => t.id === trackId);
    if (idx !== -1) {
      this.managedUpcoming.splice(idx, 1);
    }
  }
}
