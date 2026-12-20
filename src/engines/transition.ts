import type { Logger } from "../config/logger.js";
import type { SpotifyTrack } from "../spotify/types.js";
import type { ContextEngine } from "./context.js";
import type { MusicIntelligenceEngine } from "./music-intelligence.js";
import type { PlaybackEngine } from "./playback.js";
import type { IntelligentQueueEngine } from "./queue.js";

export interface TransitionOptions {
  vibe: string;
  searchQueries: string[];
  avoidKeywords?: string[];
  preferInstrumental?: boolean;
  interruptCurrent?: boolean;
  targetVolume?: number;
  fadeSteps?: number;
  fadeStepDelayMs?: number;
  sleepTimerMinutes?: number;
  reason?: string;
}

export interface TransitionResult {
  vibe: string;
  searchQueries: string[];
  interrupted: boolean;
  startedTrack: SpotifyTrack | null;
  queuedTracks: SpotifyTrack[];
  targetVolume: number | null;
  sleepTimerMinutes: number | null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TransitionEngine {
  private transitionToken = 0;
  private sleepTimer: ReturnType<typeof setTimeout> | null = null;
  private sleepEndsAt: number | null = null;

  constructor(
    private readonly playback: PlaybackEngine,
    private readonly musicIntelligence: MusicIntelligenceEngine,
    private readonly queueEngine: IntelligentQueueEngine,
    private readonly context: ContextEngine,
    private readonly logger: Logger,
    private readonly delayImpl: (ms: number) => Promise<void> = defaultSleep
  ) {}

  cancelActiveRoutines(): void {
    this.transitionToken += 1;
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
      this.sleepEndsAt = null;
    }
  }

  getSleepTimerRemainingMinutes(): number | null {
    if (!this.sleepEndsAt) return null;
    const remainingMs = this.sleepEndsAt - Date.now();
    if (remainingMs <= 0) return 0;
    return Math.ceil(remainingMs / 60_000);
  }

  async transitionToVibe(options: TransitionOptions): Promise<TransitionResult> {
    this.cancelActiveRoutines();
    const myToken = this.transitionToken;

    const targetVolume =
      options.targetVolume !== undefined
        ? Math.max(0, Math.min(100, Math.round(options.targetVolume)))
        : null;

    const activeVibe = this.context.setActiveVibe({
      name: options.vibe,
      searchQueries: options.searchQueries,
      targetVolume,
      avoidKeywords: options.avoidKeywords ?? [],
      preferInstrumental: options.preferInstrumental ?? false,
      reason: options.reason ?? null
    });

    this.queueEngine.clearManagedQueue();

    const currentState = await this.playback.getState();
    const isCurrentlyPlaying = Boolean(currentState?.isPlaying && currentState.track);
    const shouldInterrupt = options.interruptCurrent ?? !isCurrentlyPlaying;

    const tracks = await this.musicIntelligence.selectTracks({
      vibe: activeVibe,
      count: 4,
      excludeTrackIds: currentState?.track ? new Set([currentState.track.id]) : undefined
    });

    let startedTrack: SpotifyTrack | null = null;
    let queuedTracks: SpotifyTrack[] = [];

    if (shouldInterrupt && tracks.length > 0) {
      await this.playback.playTracks(tracks, activeVibe.name);
      startedTrack = tracks[0] ?? null;
      queuedTracks = tracks.slice(1);
    } else if (tracks.length > 0) {
      for (const track of tracks.slice(0, 3)) {
        await this.playback.addToQueue(track);
        queuedTracks.push(track);
      }
    }

    if (targetVolume !== null) {
      const startVolume = currentState?.device?.volumePercent ?? null;
      const steps = options.fadeSteps ?? (targetVolume <= 25 ? 5 : 3);
      const stepDelayMs = options.fadeStepDelayMs ?? (targetVolume <= 25 ? 1_200 : 400);
      await this.rampVolume(startVolume, targetVolume, steps, stepDelayMs, myToken);
    }

    this.queueEngine.startMonitoring();

    let activeSleepTimer: number | null = null;
    if (options.sleepTimerMinutes !== undefined && options.sleepTimerMinutes > 0) {
      activeSleepTimer = Math.round(options.sleepTimerMinutes);
      const startForSleep = targetVolume ?? currentState?.device?.volumePercent ?? 25;
      this.scheduleSleepTimer(activeSleepTimer, startForSleep, options.fadeStepDelayMs ?? 1_200, myToken);
    }

    this.logger.info("vibe_transition_complete", {
      vibe: activeVibe.name,
      interrupted: shouldInterrupt,
      targetVolume,
      sleepTimerMinutes: activeSleepTimer
    });

    return {
      vibe: activeVibe.name,
      searchQueries: activeVibe.searchQueries,
      interrupted: shouldInterrupt,
      startedTrack,
      queuedTracks,
      targetVolume,
      sleepTimerMinutes: activeSleepTimer
    };
  }

  private async rampVolume(
    fromVolume: number | null,
    toVolume: number,
    steps: number,
    stepDelayMs: number,
    token: number
  ): Promise<void> {
    if (fromVolume === null || Math.abs(fromVolume - toVolume) <= 3 || steps <= 1) {
      if (this.transitionToken !== token) return;
      try {
        await this.playback.setVolume(toVolume);
      } catch (err) {
        this.logger.debug("volume_set_skipped", { err });
      }
      return;
    }

    const totalSteps = Math.max(2, steps);
    for (let i = 1; i <= totalSteps; i += 1) {
      if (this.transitionToken !== token) return;
      const nextVolume = Math.round(fromVolume + ((toVolume - fromVolume) * i) / totalSteps);
      try {
        await this.playback.setVolume(nextVolume);
      } catch (err) {
        this.logger.debug("volume_ramp_step_skipped", { err });
        return;
      }
      if (i < totalSteps && stepDelayMs > 0) {
        await this.delayImpl(stepDelayMs);
      }
    }
  }

  private scheduleSleepTimer(
    minutes: number,
    currentTargetVolume: number,
    stepDelayMs: number,
    token: number
  ): void {
    const durationMs = minutes * 60_000;
    this.sleepEndsAt = Date.now() + durationMs;
    this.sleepTimer = setTimeout(() => {
      void (async () => {
        if (this.transitionToken !== token) return;
        this.sleepTimer = null;
        this.sleepEndsAt = null;
        await this.rampVolume(currentTargetVolume, 0, 4, stepDelayMs, token);
        if (this.transitionToken !== token) return;
        try {
          await this.playback.pause();
          this.queueEngine.stopMonitoring();
          this.logger.info("sleep_timer_paused_playback");
        } catch (err) {
          this.logger.warn("sleep_timer_pause_failed", { err });
        }
      })();
    }, durationMs);
    this.sleepTimer.unref();
  }
}
