import type { Logger } from "../config/logger.js";
import type { SpotifyAuthManager } from "./oauth.js";
import {
  LaudeError,
  type PlaybackQueueState,
  type PlaybackState,
  type SpotifyDevice,
  type SpotifyPlaylistSummary,
  type SpotifyProvider,
  type SpotifyTrack
} from "./types.js";

const API_BASE = "https://api.spotify.com/v1";
const REQUEST_TIMEOUT_MS = 15_000;

interface RawArtist {
  name?: string;
}

interface RawTrack {
  id?: string;
  uri?: string;
  name?: string;
  artists?: RawArtist[];
  album?: { name?: string };
  duration_ms?: number;
  explicit?: boolean;
  popularity?: number;
}

interface RawDevice {
  id?: string | null;
  name?: string;
  type?: string;
  is_active?: boolean;
  is_restricted?: boolean;
  volume_percent?: number | null;
}

function mapTrack(raw: RawTrack | null | undefined): SpotifyTrack | null {
  if (!raw || typeof raw.id !== "string" || typeof raw.uri !== "string" || typeof raw.name !== "string") {
    return null;
  }
  const artists = Array.isArray(raw.artists)
    ? raw.artists
        .map((artist) => artist.name)
        .filter((name): name is string => typeof name === "string" && name.length > 0)
    : [];
  return {
    id: raw.id,
    uri: raw.uri,
    name: raw.name,
    artists: artists.length > 0 ? artists : ["Unknown Artist"],
    album: typeof raw.album?.name === "string" ? raw.album.name : "Unknown Album",
    durationMs: typeof raw.duration_ms === "number" ? raw.duration_ms : 0,
    explicit: Boolean(raw.explicit),
    popularity: typeof raw.popularity === "number" ? raw.popularity : 0
  };
}

function mapDevice(raw: RawDevice | null | undefined): SpotifyDevice | null {
  if (!raw || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  return {
    id: raw.id,
    name: raw.name,
    type: typeof raw.type === "string" ? raw.type : "Unknown",
    isActive: Boolean(raw.is_active),
    isRestricted: Boolean(raw.is_restricted),
    volumePercent: typeof raw.volume_percent === "number" ? raw.volume_percent : null
  };
}

export class SpotifyClient implements SpotifyProvider {
  constructor(
    private readonly auth: SpotifyAuthManager,
    private readonly logger: Logger,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private async request<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    options: { query?: Record<string, string | number | undefined>; body?: unknown } = {},
    allowRefresh = true
  ): Promise<T | null> {
    const token = await this.auth.getValidAccessToken();
    const url = new URL(`${API_BASE}${path}`);
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.body !== undefined ? { "Content-Type": "application/json" } : {})
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch (err) {
      this.logger.error("spotify_network_error", { path, err });
      throw new LaudeError(
        "spotify_unavailable",
        "Could not reach Spotify right now. Check your internet connection and try again."
      );
    }

    if (response.status === 401 && allowRefresh) {
      await this.auth.forceRefresh();
      return this.request<T>(method, path, options, false);
    }

    if (response.status === 204) {
      return null;
    }

    if (response.status === 403) {
      this.logger.warn("spotify_forbidden", { path, status: 403 });
      throw new LaudeError(
        "premium_required",
        "Spotify blocked this action. Make sure you are signed in with a Spotify Premium account and re-run 'npx -y laude-mcp connect' if permissions changed."
      );
    }

    if (response.status === 404) {
      this.logger.warn("spotify_not_found", { path, status: 404 });
      throw new LaudeError(
        "no_active_device",
        "No active Spotify device was found. Open Spotify on your Mac, phone, or speaker and try again."
      );
    }

    if (response.status === 429) {
      this.logger.warn("spotify_rate_limited", { path, status: 429 });
      throw new LaudeError(
        "rate_limited",
        "Spotify asked us to slow down for a moment. Try again in a few seconds."
      );
    }

    if (!response.ok) {
      this.logger.error("spotify_api_error", { path, status: response.status });
      throw new LaudeError(
        "spotify_unavailable",
        "Spotify returned an unexpected error. Try again in a moment."
      );
    }

    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  async getPlaybackState(): Promise<PlaybackState | null> {
    const data = await this.request<{
      is_playing?: boolean;
      progress_ms?: number;
      item?: RawTrack | null;
      device?: RawDevice | null;
      shuffle_state?: boolean;
      repeat_state?: "off" | "track" | "context";
    }>("GET", "/me/player");

    if (!data) return null;
    return {
      isPlaying: Boolean(data.is_playing),
      progressMs: typeof data.progress_ms === "number" ? data.progress_ms : 0,
      track: mapTrack(data.item),
      device: mapDevice(data.device),
      shuffleState: Boolean(data.shuffle_state),
      repeatState: data.repeat_state ?? "off"
    };
  }

  async getDevices(): Promise<SpotifyDevice[]> {
    const data = await this.request<{ devices?: RawDevice[] }>("GET", "/me/player/devices");
    if (!data || !Array.isArray(data.devices)) return [];
    return data.devices.map(mapDevice).filter((d): d is SpotifyDevice => d !== null);
  }

  async play(options: { uris?: string[]; contextUri?: string; deviceId?: string }): Promise<void> {
    const body: Record<string, unknown> = {};
    if (options.uris && options.uris.length > 0) body.uris = options.uris;
    if (options.contextUri) body.context_uri = options.contextUri;

    await this.request("PUT", "/me/player/play", {
      query: { device_id: options.deviceId },
      body: Object.keys(body).length > 0 ? body : undefined
    });
  }

  async pause(deviceId?: string): Promise<void> {
    await this.request("PUT", "/me/player/pause", {
      query: { device_id: deviceId }
    });
  }

  async nextTrack(deviceId?: string): Promise<void> {
    await this.request("POST", "/me/player/next", {
      query: { device_id: deviceId }
    });
  }

  async previousTrack(deviceId?: string): Promise<void> {
    await this.request("POST", "/me/player/previous", {
      query: { device_id: deviceId }
    });
  }

  async seek(positionMs: number, deviceId?: string): Promise<void> {
    const clamped = Math.max(0, Math.round(positionMs));
    await this.request("PUT", "/me/player/seek", {
      query: { position_ms: clamped, device_id: deviceId }
    });
  }

  async setVolume(volumePercent: number, deviceId?: string): Promise<void> {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    await this.request("PUT", "/me/player/volume", {
      query: { volume_percent: clamped, device_id: deviceId }
    });
  }

  async setShuffle(state: boolean, deviceId?: string): Promise<void> {
    await this.request("PUT", "/me/player/shuffle", {
      query: { state: state ? "true" : "false", device_id: deviceId }
    });
  }

  async setRepeat(state: "off" | "track" | "context", deviceId?: string): Promise<void> {
    await this.request("PUT", "/me/player/repeat", {
      query: { state, device_id: deviceId }
    });
  }

  async transferPlayback(deviceId: string, play = true): Promise<void> {
    await this.request("PUT", "/me/player", {
      body: { device_ids: [deviceId], play }
    });
  }

  async addToQueue(uri: string, deviceId?: string): Promise<void> {
    await this.request("POST", "/me/player/queue", {
      query: { uri, device_id: deviceId }
    });
  }

  async getQueue(): Promise<PlaybackQueueState> {
    const data = await this.request<{
      currently_playing?: RawTrack | null;
      queue?: RawTrack[];
    }>("GET", "/me/player/queue");

    if (!data) {
      return { currentlyPlaying: null, queue: [] };
    }
    const queue = Array.isArray(data.queue)
      ? data.queue.map(mapTrack).filter((t): t is SpotifyTrack => t !== null)
      : [];
    return {
      currentlyPlaying: mapTrack(data.currently_playing),
      queue
    };
  }

  async searchTracks(query: string, limit = 15): Promise<SpotifyTrack[]> {
    const clampedLimit = Math.max(1, Math.min(50, limit));
    const data = await this.request<{ tracks?: { items?: RawTrack[] } }>("GET", "/search", {
      query: { q: query, type: "track", limit: clampedLimit }
    });
    const items = data?.tracks?.items;
    if (!Array.isArray(items)) return [];
    return items.map(mapTrack).filter((t): t is SpotifyTrack => t !== null);
  }

  async getUserPlaylists(limit = 20): Promise<SpotifyPlaylistSummary[]> {
    const clampedLimit = Math.max(1, Math.min(50, limit));
    const data = await this.request<{
      items?: Array<{
        id?: string;
        name?: string;
        description?: string;
        tracks?: { total?: number };
      }>;
    }>("GET", "/me/playlists", {
      query: { limit: clampedLimit }
    });
    const items = data?.items;
    if (!Array.isArray(items)) return [];
    return items
      .filter((item): item is { id: string; name: string; description?: string; tracks?: { total?: number } } =>
        typeof item.id === "string" && typeof item.name === "string"
      )
      .map((item) => ({
        id: item.id,
        name: item.name,
        description: typeof item.description === "string" ? item.description : "",
        trackCount: typeof item.tracks?.total === "number" ? item.tracks.total : 0
      }));
  }

  async getPlaylistTracks(playlistId: string, limit = 30): Promise<SpotifyTrack[]> {
    const clampedLimit = Math.max(1, Math.min(50, limit));
    const data = await this.request<{ items?: Array<{ track?: RawTrack | null }> }>(
      "GET",
      `/playlists/${encodeURIComponent(playlistId)}/tracks`,
      {
        query: { limit: clampedLimit }
      }
    );
    const items = data?.items;
    if (!Array.isArray(items)) return [];
    return items
      .map((item) => mapTrack(item.track))
      .filter((t): t is SpotifyTrack => t !== null);
  }

  async getSavedTracks(limit = 20): Promise<SpotifyTrack[]> {
    const clampedLimit = Math.max(1, Math.min(50, limit));
    const data = await this.request<{ items?: Array<{ track?: RawTrack }> }>("GET", "/me/tracks", {
      query: { limit: clampedLimit }
    });
    const items = data?.items;
    if (!Array.isArray(items)) return [];
    return items
      .map((item) => mapTrack(item.track))
      .filter((t): t is SpotifyTrack => t !== null);
  }

  async saveTrack(trackId: string): Promise<void> {
    await this.request("PUT", "/me/tracks", {
      query: { ids: trackId }
    });
  }

  async removeSavedTrack(trackId: string): Promise<void> {
    await this.request("DELETE", "/me/tracks", {
      query: { ids: trackId }
    });
  }

  async getTopTracks(limit = 20): Promise<SpotifyTrack[]> {
    const clampedLimit = Math.max(1, Math.min(50, limit));
    const data = await this.request<{ items?: RawTrack[] }>("GET", "/me/top/tracks", {
      query: { limit: clampedLimit, time_range: "short_term" }
    });
    const items = data?.items;
    if (!Array.isArray(items)) return [];
    return items.map(mapTrack).filter((t): t is SpotifyTrack => t !== null);
  }

  async getTopArtists(
    limit = 15
  ): Promise<Array<{ id: string; name: string; genres: string[] }>> {
    const clampedLimit = Math.max(1, Math.min(50, limit));
    const data = await this.request<{
      items?: Array<{ id?: string; name?: string; genres?: string[] }>;
    }>("GET", "/me/top/artists", {
      query: { limit: clampedLimit, time_range: "short_term" }
    });
    const items = data?.items;
    if (!Array.isArray(items)) return [];
    return items
      .filter((a): a is { id: string; name: string; genres?: string[] } =>
        typeof a.id === "string" && typeof a.name === "string"
      )
      .map((a) => ({
        id: a.id,
        name: a.name,
        genres: Array.isArray(a.genres) ? a.genres.filter((g): g is string => typeof g === "string") : []
      }));
  }

  async getRecentlyPlayed(limit = 20): Promise<SpotifyTrack[]> {
    const clampedLimit = Math.max(1, Math.min(50, limit));
    const data = await this.request<{ items?: Array<{ track?: RawTrack }> }>(
      "GET",
      "/me/player/recently-played",
      { query: { limit: clampedLimit } }
    );
    const items = data?.items;
    if (!Array.isArray(items)) return [];
    return items
      .map((item) => mapTrack(item.track))
      .filter((t): t is SpotifyTrack => t !== null);
  }

  async getCurrentUserId(): Promise<string> {
    const data = await this.request<{ id?: string }>("GET", "/me");
    if (!data?.id) {
      throw new LaudeError(
        "spotify_unavailable",
        "Could not read your Spotify profile right now. Try again in a moment."
      );
    }
    return data.id;
  }

  async createPlaylist(
    userId: string,
    name: string,
    description: string,
    isPublic = false
  ): Promise<{ id: string; url: string }> {
    const data = await this.request<{ id?: string; external_urls?: { spotify?: string } }>(
      "POST",
      `/users/${encodeURIComponent(userId)}/playlists`,
      {
        body: { name, description, public: isPublic }
      }
    );
    if (!data?.id) {
      throw new LaudeError("spotify_unavailable", "Could not create the playlist on Spotify.");
    }
    return {
      id: data.id,
      url: data.external_urls?.spotify ?? ""
    };
  }

  async addTracksToPlaylist(playlistId: string, uris: string[]): Promise<void> {
    if (uris.length === 0) return;
    await this.request("POST", `/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      body: { uris: uris.slice(0, 100) }
    });
  }
}
