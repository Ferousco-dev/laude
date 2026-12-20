import {
  LaudeError,
  type PlaybackQueueState,
  type PlaybackState,
  type SpotifyDevice,
  type SpotifyPlaylistSummary,
  type SpotifyProvider,
  type SpotifyTrack
} from "../src/spotify/types.js";

export function makeTrack(overrides: Partial<SpotifyTrack> & { id: string }): SpotifyTrack {
  return {
    id: overrides.id,
    uri: overrides.uri ?? `spotify:track:${overrides.id}`,
    name: overrides.name ?? `Track ${overrides.id}`,
    artists: overrides.artists ?? [`Artist ${overrides.id}`],
    album: overrides.album ?? `Album ${overrides.id}`,
    durationMs: overrides.durationMs ?? 210_000,
    explicit: overrides.explicit ?? false,
    popularity: overrides.popularity ?? 60
  };
}

export class MockSpotifyProvider implements SpotifyProvider {
  devices: SpotifyDevice[] = [
    {
      id: "device-mac",
      name: "MacBook Pro",
      type: "Computer",
      isActive: true,
      isRestricted: false,
      volumePercent: 60
    }
  ];

  playbackState: PlaybackState | null = {
    isPlaying: false,
    progressMs: 0,
    track: null,
    device: this.devices[0] ?? null,
    shuffleState: false,
    repeatState: "off"
  };

  catalog: SpotifyTrack[] = [];
  playlists: SpotifyPlaylistSummary[] = [];
  playlistTracks: Record<string, SpotifyTrack[]> = {};
  savedTracks: SpotifyTrack[] = [];
  likedTrackIds = new Set<string>();
  topArtists: Array<{ id: string; name: string; genres: string[] }> = [];
  recentlyPlayed: SpotifyTrack[] = [];
  shuffleState = false;
  repeatState: "off" | "track" | "context" = "off";
  transferredDeviceId: string | null = null;
  createdPlaylists: Array<{ id: string; name: string; uris: string[] }> = [];
  queuedUris: string[] = [];
  playedUris: string[][] = [];
  volumeHistory: number[] = [];
  pauseCalls = 0;
  skipCalls = 0;
  previousCalls = 0;
  searchDelayMs = 0;
  searchQueriesCalled: string[] = [];

  async getPlaybackState(): Promise<PlaybackState | null> {
    return this.playbackState;
  }

  async getDevices(): Promise<SpotifyDevice[]> {
    return this.devices;
  }

  async play(options: { uris?: string[]; contextUri?: string; deviceId?: string }): Promise<void> {
    if (options.uris && options.uris.length > 0) {
      this.playedUris.push(options.uris);
      const firstTrack = this.catalog.find((t) => t.uri === options.uris?.[0]) ?? null;
      this.playbackState = {
        isPlaying: true,
        progressMs: 0,
        track: firstTrack,
        device: this.devices[0] ?? null,
        shuffleState: false,
        repeatState: "off"
      };
    } else if (this.playbackState) {
      this.playbackState.isPlaying = true;
    }
  }

  async pause(): Promise<void> {
    this.pauseCalls += 1;
    if (this.playbackState) {
      this.playbackState.isPlaying = false;
    }
  }

  async nextTrack(): Promise<void> {
    this.skipCalls += 1;
  }

  async previousTrack(): Promise<void> {
    this.previousCalls += 1;
  }

  async seek(positionMs: number): Promise<void> {
    if (this.playbackState) {
      this.playbackState.progressMs = positionMs;
    }
  }

  async setVolume(volumePercent: number): Promise<void> {
    if (this.devices.length === 0) {
      throw new LaudeError("no_active_device", "No active Spotify device.");
    }
    this.volumeHistory.push(volumePercent);
    if (this.playbackState?.device) {
      this.playbackState.device.volumePercent = volumePercent;
    }
    if (this.devices[0]) {
      this.devices[0].volumePercent = volumePercent;
    }
  }

  async setShuffle(state: boolean): Promise<void> {
    this.shuffleState = state;
  }

  async setRepeat(state: "off" | "track" | "context"): Promise<void> {
    this.repeatState = state;
  }

  async transferPlayback(deviceId: string): Promise<void> {
    this.transferredDeviceId = deviceId;
  }

  async addToQueue(uri: string): Promise<void> {
    this.queuedUris.push(uri);
  }

  async getQueue(): Promise<PlaybackQueueState> {
    const queue = this.queuedUris
      .map((uri) => this.catalog.find((t) => t.uri === uri))
      .filter((t): t is SpotifyTrack => t !== undefined);
    return {
      currentlyPlaying: this.playbackState?.track ?? null,
      queue
    };
  }

  async searchTracks(query: string, limit = 15): Promise<SpotifyTrack[]> {
    this.searchQueriesCalled.push(query);
    if (this.searchDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.searchDelayMs));
    }
    return this.catalog.slice(0, limit);
  }

  async getUserPlaylists(limit = 20): Promise<SpotifyPlaylistSummary[]> {
    return this.playlists.slice(0, limit);
  }

  async getPlaylistTracks(playlistId: string, limit = 30): Promise<SpotifyTrack[]> {
    return (this.playlistTracks[playlistId] ?? []).slice(0, limit);
  }

  async getSavedTracks(limit = 20): Promise<SpotifyTrack[]> {
    return this.savedTracks.slice(0, limit);
  }

  async saveTrack(trackId: string): Promise<void> {
    this.likedTrackIds.add(trackId);
  }

  async removeSavedTrack(trackId: string): Promise<void> {
    this.likedTrackIds.delete(trackId);
  }

  async getTopTracks(limit = 20): Promise<SpotifyTrack[]> {
    return this.savedTracks.slice(0, limit);
  }

  async getTopArtists(limit = 15): Promise<Array<{ id: string; name: string; genres: string[] }>> {
    return this.topArtists.slice(0, limit);
  }

  async getRecentlyPlayed(limit = 20): Promise<SpotifyTrack[]> {
    return this.recentlyPlayed.slice(0, limit);
  }

  async getCurrentUserId(): Promise<string> {
    return "mock-user-1";
  }

  async createPlaylist(
    _userId: string,
    name: string
  ): Promise<{ id: string; url: string }> {
    const id = `playlist-${this.createdPlaylists.length + 1}`;
    this.createdPlaylists.push({ id, name, uris: [] });
    return { id, url: `https://open.spotify.com/playlist/${id}` };
  }

  async addTracksToPlaylist(playlistId: string, uris: string[]): Promise<void> {
    const found = this.createdPlaylists.find((p) => p.id === playlistId);
    if (found) found.uris.push(...uris);
  }
}
