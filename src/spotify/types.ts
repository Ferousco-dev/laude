export interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  artists: string[];
  album: string;
  durationMs: number;
  explicit: boolean;
  popularity: number;
}

export interface SpotifyDevice {
  id: string;
  name: string;
  type: string;
  isActive: boolean;
  isRestricted: boolean;
  volumePercent: number | null;
}

export interface PlaybackState {
  isPlaying: boolean;
  progressMs: number;
  track: SpotifyTrack | null;
  device: SpotifyDevice | null;
  shuffleState: boolean;
  repeatState: "off" | "track" | "context";
}

export interface PlaybackQueueState {
  currentlyPlaying: SpotifyTrack | null;
  queue: SpotifyTrack[];
}

export interface SpotifyTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
}

export interface SpotifyPlaylistSummary {
  id: string;
  name: string;
  description: string;
  trackCount: number;
}

export interface SpotifyProvider {
  getPlaybackState(): Promise<PlaybackState | null>;
  getDevices(): Promise<SpotifyDevice[]>;
  play(options: { uris?: string[]; contextUri?: string; deviceId?: string }): Promise<void>;
  pause(deviceId?: string): Promise<void>;
  nextTrack(deviceId?: string): Promise<void>;
  previousTrack(deviceId?: string): Promise<void>;
  seek(positionMs: number, deviceId?: string): Promise<void>;
  setVolume(volumePercent: number, deviceId?: string): Promise<void>;
  setShuffle(state: boolean, deviceId?: string): Promise<void>;
  setRepeat(state: "off" | "track" | "context", deviceId?: string): Promise<void>;
  transferPlayback(deviceId: string, play?: boolean): Promise<void>;
  addToQueue(uri: string, deviceId?: string): Promise<void>;
  getQueue(): Promise<PlaybackQueueState>;
  searchTracks(query: string, limit?: number): Promise<SpotifyTrack[]>;
  getUserPlaylists(limit?: number): Promise<SpotifyPlaylistSummary[]>;
  getPlaylistTracks(playlistId: string, limit?: number): Promise<SpotifyTrack[]>;
  getSavedTracks(limit?: number): Promise<SpotifyTrack[]>;
  saveTrack(trackId: string): Promise<void>;
  removeSavedTrack(trackId: string): Promise<void>;
  getTopTracks(limit?: number): Promise<SpotifyTrack[]>;
  getTopArtists(limit?: number): Promise<Array<{ id: string; name: string; genres: string[] }>>;
  getRecentlyPlayed(limit?: number): Promise<SpotifyTrack[]>;
  getCurrentUserId(): Promise<string>;
  createPlaylist(
    userId: string,
    name: string,
    description: string,
    isPublic?: boolean
  ): Promise<{ id: string; url: string }>;
  addTracksToPlaylist(playlistId: string, uris: string[]): Promise<void>;
}

export type LaudeErrorCode =
  | "not_authenticated"
  | "no_active_device"
  | "premium_required"
  | "rate_limited"
  | "spotify_unavailable"
  | "invalid_input"
  | "oauth_failed"
  | "internal_error";

export class LaudeError extends Error {
  readonly code: LaudeErrorCode;
  readonly userMessage: string;

  constructor(code: LaudeErrorCode, userMessage: string) {
    super(userMessage);
    this.name = "LaudeError";
    this.code = code;
    this.userMessage = userMessage;
  }
}
