import type { Logger } from "../config/logger.js";
import {
  LaudeError,
  type PlaybackQueueState,
  type PlaybackState,
  type SpotifyDevice,
  type SpotifyProvider,
  type SpotifyTrack
} from "../spotify/types.js";
import type { PreferenceEngine } from "./preferences.js";

export class PlaybackEngine {
  private preferredDeviceId: string | null = null;
  private preferredDeviceCheckedAt = 0;
  private readonly deviceCacheTtlMs = 60_000;

  constructor(
    private readonly spotify: SpotifyProvider,
    private readonly preferences: PreferenceEngine,
    private readonly logger: Logger
  ) {}

  async getState(): Promise<PlaybackState | null> {
    const state = await this.spotify.getPlaybackState();
    if (state?.device && !state.device.isRestricted) {
      this.preferredDeviceId = state.device.id;
      this.preferredDeviceCheckedAt = Date.now();
    }
    return state;
  }

  async getDevices(): Promise<SpotifyDevice[]> {
    const devices = await this.spotify.getDevices();
    if (devices.length === 0) {
      this.preferredDeviceId = null;
      this.preferredDeviceCheckedAt = 0;
    }
    return devices;
  }

  setPreferredDevice(deviceId: string | null): void {
    this.preferredDeviceId = deviceId;
    this.preferredDeviceCheckedAt = deviceId ? Date.now() : 0;
  }

  async resolveDeviceId(explicitDeviceId?: string, forceRefresh = false): Promise<string> {
    if (explicitDeviceId) {
      this.preferredDeviceId = explicitDeviceId;
      this.preferredDeviceCheckedAt = Date.now();
      return explicitDeviceId;
    }

    if (
      !forceRefresh &&
      this.preferredDeviceId &&
      Date.now() - this.preferredDeviceCheckedAt < this.deviceCacheTtlMs
    ) {
      return this.preferredDeviceId;
    }

    const devices = await this.spotify.getDevices();
    const usable = devices.filter((d) => !d.isRestricted);
    if (usable.length === 0) {
      this.preferredDeviceId = null;
      this.preferredDeviceCheckedAt = 0;
      throw new LaudeError(
        "no_active_device",
        "No Spotify device is available right now. Open Spotify on your Mac, phone, or speaker and try again."
      );
    }

    const active = usable.find((d) => d.isActive);
    if (active) {
      this.preferredDeviceId = active.id;
      this.preferredDeviceCheckedAt = Date.now();
      return active.id;
    }

    if (this.preferredDeviceId) {
      const remembered = usable.find((d) => d.id === this.preferredDeviceId);
      if (remembered) {
        this.preferredDeviceCheckedAt = Date.now();
        return remembered.id;
      }
    }

    const computer = usable.find((d) => d.type.toLowerCase() === "computer");
    const chosen = computer ?? usable[0];
    if (!chosen) {
      throw new LaudeError(
        "no_active_device",
        "No Spotify device is available right now. Open Spotify on your Mac, phone, or speaker and try again."
      );
    }
    this.preferredDeviceId = chosen.id;
    this.preferredDeviceCheckedAt = Date.now();
    return chosen.id;
  }

  private async runWithDevice<T>(
    explicitDeviceId: string | undefined,
    action: (deviceId: string) => Promise<T>
  ): Promise<T> {
    const deviceId = await this.resolveDeviceId(explicitDeviceId);
    try {
      return await action(deviceId);
    } catch (err) {
      if (!explicitDeviceId && err instanceof LaudeError && err.code === "no_active_device") {
        this.preferredDeviceId = null;
        this.preferredDeviceCheckedAt = 0;
        const freshId = await this.resolveDeviceId(undefined, true);
        return action(freshId);
      }
      throw err;
    }
  }

  async playTracks(tracks: SpotifyTrack[], mode: string, deviceId?: string): Promise<void> {
    if (tracks.length === 0) {
      throw new LaudeError("invalid_input", "No matching tracks were found to play.");
    }
    await this.runWithDevice(deviceId, (targetDeviceId) =>
      this.spotify.play({
        uris: tracks.map((t) => t.uri),
        deviceId: targetDeviceId
      })
    );
    const first = tracks[0];
    if (first) {
      this.preferences.recordPlay({
        trackId: first.id,
        trackUri: first.uri,
        trackName: first.name,
        artistName: first.artists[0] ?? "Unknown Artist",
        mode,
        skipped: false
      });
    }
    this.logger.info("playback_started", { mode, trackCount: tracks.length });
  }

  async resume(deviceId?: string): Promise<void> {
    await this.runWithDevice(deviceId, (targetDeviceId) =>
      this.spotify.play({ deviceId: targetDeviceId })
    );
    this.logger.info("playback_resumed");
  }

  async pause(deviceId?: string): Promise<void> {
    await this.runWithDevice(deviceId, (targetDeviceId) => this.spotify.pause(targetDeviceId));
    this.logger.info("playback_paused");
  }

  async skip(mode: string, deviceId?: string): Promise<SpotifyTrack | null> {
    const before = await this.spotify.getPlaybackState();
    if (before?.track) {
      this.preferences.recordPlay({
        trackId: before.track.id,
        trackUri: before.track.uri,
        trackName: before.track.name,
        artistName: before.track.artists[0] ?? "Unknown Artist",
        mode,
        skipped: true
      });
    }
    await this.runWithDevice(deviceId ?? before?.device?.id, (targetDeviceId) =>
      this.spotify.nextTrack(targetDeviceId)
    );
    this.logger.info("playback_skipped", { mode });
    return before?.track ?? null;
  }

  async previous(deviceId?: string): Promise<void> {
    await this.runWithDevice(deviceId, (targetDeviceId) =>
      this.spotify.previousTrack(targetDeviceId)
    );
    this.logger.info("playback_previous");
  }

  async seek(positionMs: number, deviceId?: string): Promise<number> {
    const clamped = Math.max(0, Math.round(positionMs));
    await this.runWithDevice(deviceId, (targetDeviceId) =>
      this.spotify.seek(clamped, targetDeviceId)
    );
    return clamped;
  }

  async setVolume(volumePercent: number, deviceId?: string): Promise<number> {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    await this.runWithDevice(deviceId, (targetDeviceId) =>
      this.spotify.setVolume(clamped, targetDeviceId)
    );
    this.logger.info("playback_volume_set", { volumePercent: clamped });
    return clamped;
  }

  async addToQueue(track: SpotifyTrack, deviceId?: string): Promise<void> {
    await this.runWithDevice(deviceId, (targetDeviceId) =>
      this.spotify.addToQueue(track.uri, targetDeviceId)
    );
  }

  async getQueue(): Promise<PlaybackQueueState> {
    return this.spotify.getQueue();
  }

  async searchTracks(query: string, limit = 10): Promise<SpotifyTrack[]> {
    return this.spotify.searchTracks(query, limit);
  }

  async savePlaylist(name: string, description: string, uris: string[]): Promise<{ id: string; url: string }> {
    const userId = await this.spotify.getCurrentUserId();
    const created = await this.spotify.createPlaylist(userId, name, description, false);
    await this.spotify.addTracksToPlaylist(created.id, uris);
    return created;
  }
}
