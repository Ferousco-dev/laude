import type { Logger } from "../config/logger.js";
import type {
  SpotifyPlaylistSummary,
  SpotifyProvider,
  SpotifyTrack
} from "../spotify/types.js";
import type { ActiveVibe } from "./context.js";
import type { PreferenceEngine } from "./preferences.js";

export interface SelectionOptions {
  vibe: ActiveVibe;
  count: number;
  excludeTrackIds?: ReadonlySet<string>;
}

interface ScoredTrack {
  track: SpotifyTrack;
  score: number;
}

const PLAYLIST_CACHE_TTL_MS = 5 * 60_000;
const MAX_DISCOVERED_ARTISTS = 40;

export class MusicIntelligenceEngine {
  private queryCursor = new Map<string, number>();
  private discoveredArtists = new Map<string, string[]>();
  private expansionCursor = new Map<string, number>();
  private playlistCache: { items: SpotifyPlaylistSummary[]; fetchedAt: number } | null = null;

  constructor(
    private readonly spotify: SpotifyProvider,
    private readonly preferences: PreferenceEngine,
    private readonly logger: Logger
  ) {}

  rotateSeed(vibe: ActiveVibe): void {
    const current = this.queryCursor.get(vibe.name) ?? 0;
    this.queryCursor.set(vibe.name, current + 1);
    const exp = this.expansionCursor.get(vibe.name) ?? 0;
    this.expansionCursor.set(vibe.name, exp + 1);
  }

  getDiscoveredArtists(vibeName: string): string[] {
    return [...(this.discoveredArtists.get(vibeName) ?? [])];
  }

  async selectTracks(options: SelectionOptions): Promise<SpotifyTrack[]> {
    const { vibe } = options;
    const dislikedIds = this.preferences.getDislikedTrackIds();
    const lastPlayedIds = this.preferences.getLastPlayedTrackIds();
    const explicitAllowed = this.preferences.getSetting<boolean>("explicitAllowed", true);
    const favoriteArtistsList = this.preferences.getFavoriteArtists().map((a) => a.artistName);
    const favoriteArtistsLower = favoriteArtistsList.map((a) => a.toLowerCase());

    const queries = this.pickQueries(vibe, favoriteArtistsList);
    const candidateMap = new Map<string, { track: SpotifyTrack; fromUserPlaylist: boolean }>();

    const [searches, playlistTracks] = await Promise.all([
      Promise.all(
        queries.map(async (q) => {
          try {
            return await this.spotify.searchTracks(q, 15);
          } catch (err) {
            this.logger.warn("music_search_query_failed", { vibe: vibe.name, err });
            return [];
          }
        })
      ),
      this.fetchMatchingPlaylistTracks(vibe)
    ]);

    for (const track of playlistTracks) {
      if (!candidateMap.has(track.id)) {
        candidateMap.set(track.id, { track, fromUserPlaylist: true });
      }
      this.recordDiscoveredArtists(vibe.name, track.artists);
    }

    for (const batch of searches) {
      for (const track of batch) {
        if (!candidateMap.has(track.id)) {
          candidateMap.set(track.id, { track, fromUserPlaylist: false });
        }
        this.recordDiscoveredArtists(vibe.name, track.artists);
      }
    }

    // Hard filter: never re-pick disliked tracks, already queued tracks, or the last N played tracks.
    const blockedIds = new Set<string>([
      ...dislikedIds,
      ...lastPlayedIds,
      ...(options.excludeTrackIds ?? [])
    ]);
    const scored: ScoredTrack[] = [];

    for (const entry of candidateMap.values()) {
      const { track, fromUserPlaylist } = entry;
      if (blockedIds.has(track.id)) continue;
      if (!explicitAllowed && track.explicit) continue;
      if (track.durationMs > 0 && track.durationMs < 45_000) continue;

      const score = this.scoreTrack(track, vibe, favoriteArtistsLower, fromUserPlaylist);
      scored.push({ track, score });
    }

    scored.sort((a, b) => b.score - a.score);

    const chosen: SpotifyTrack[] = [];
    const chosenArtists = new Set<string>();

    for (const item of scored) {
      if (chosen.length >= options.count) break;
      const primaryArtist = (item.track.artists[0] ?? "").toLowerCase();
      if (chosenArtists.has(primaryArtist)) continue;
      chosen.push(item.track);
      chosenArtists.add(primaryArtist);
    }

    if (chosen.length < options.count) {
      const chosenIds = new Set(chosen.map((t) => t.id));
      for (const item of scored) {
        if (chosen.length >= options.count) break;
        if (chosenIds.has(item.track.id)) continue;
        chosen.push(item.track);
        chosenIds.add(item.track.id);
      }
    }

    this.logger.info("tracks_selected", {
      vibe: vibe.name,
      requested: options.count,
      selected: chosen.length,
      candidatePool: candidateMap.size,
      fromPlaylists: playlistTracks.length,
      queryCount: queries.length
    });

    return chosen;
  }

  private recordDiscoveredArtists(vibeName: string, artists: readonly string[]): void {
    const existing = this.discoveredArtists.get(vibeName) ?? [];
    const seen = new Set(existing.map((a) => a.toLowerCase()));
    for (const artist of artists) {
      const trimmed = artist.trim();
      if (!trimmed || trimmed.toLowerCase() === "unknown artist") continue;
      if (seen.has(trimmed.toLowerCase())) continue;
      existing.push(trimmed);
      seen.add(trimmed.toLowerCase());
      if (existing.length > MAX_DISCOVERED_ARTISTS) {
        existing.shift();
      }
    }
    this.discoveredArtists.set(vibeName, existing);
  }

  private pickQueries(vibe: ActiveVibe, favoriteArtists: readonly string[]): string[] {
    const seeds = vibe.searchQueries.length > 0 ? vibe.searchQueries : [vibe.name];
    const cursor = this.queryCursor.get(vibe.name) ?? 0;

    // While initial seeds still have unused queries, consume them first (up to 3 per batch).
    if (cursor < seeds.length) {
      const batchSize = Math.min(3, seeds.length - cursor);
      const picked = seeds.slice(cursor, cursor + batchSize);
      this.queryCursor.set(vibe.name, cursor + batchSize);
      return picked;
    }

    // Initial seed list exhausted: generate fresh queries from artists discovered in this mood
    // and the user's favourite artists instead of looping the same initial queries.
    const discovered = this.discoveredArtists.get(vibe.name) ?? [];
    const artistPool: string[] = [];
    const seen = new Set<string>();
    for (const artist of [...discovered, ...favoriteArtists]) {
      const lower = artist.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        artistPool.push(artist);
      }
    }

    if (artistPool.length > 0) {
      const expCursor = this.expansionCursor.get(vibe.name) ?? 0;
      const expanded: string[] = [];
      const vibeHint = vibe.name.trim();
      const count = Math.min(3, artistPool.length);

      for (let i = 0; i < count; i += 1) {
        const artist = artistPool[(expCursor + i) % artistPool.length];
        if (!artist) continue;
        const query =
          i % 2 === 0 && vibeHint
            ? `${artist} ${vibeHint}`
            : `artist:"${artist}"`;
        if (!expanded.includes(query)) {
          expanded.push(query);
        }
      }

      this.expansionCursor.set(vibe.name, (expCursor + count) % artistPool.length);
      return expanded;
    }

    // Only if no artists have been discovered or saved yet, fall back to rotating seeds.
    const fallbackIndex = cursor % seeds.length;
    this.queryCursor.set(vibe.name, cursor + 1);
    const fallback = seeds[fallbackIndex];
    return fallback ? [fallback] : [vibe.name];
  }

  private async fetchMatchingPlaylistTracks(vibe: ActiveVibe): Promise<SpotifyTrack[]> {
    try {
      const now = Date.now();
      if (!this.playlistCache || now - this.playlistCache.fetchedAt > PLAYLIST_CACHE_TTL_MS) {
        const items = await this.spotify.getUserPlaylists(20);
        this.playlistCache = { items, fetchedAt: now };
      }

      const words = new Set<string>(
        [vibe.name, ...vibe.searchQueries]
          .join(" ")
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 4)
      );

      const matching = this.playlistCache.items.filter((pl) => {
        if (pl.trackCount === 0) return false;
        const text = `${pl.name} ${pl.description}`.toLowerCase();
        for (const word of words) {
          if (text.includes(word)) return true;
        }
        return false;
      });

      const picked = matching[0];
      if (!picked) return [];
      return await this.spotify.getPlaylistTracks(picked.id, 25);
    } catch (err) {
      this.logger.debug("user_playlist_blend_skipped", { err });
      return [];
    }
  }

  private scoreTrack(
    track: SpotifyTrack,
    vibe: ActiveVibe,
    favoriteArtists: readonly string[],
    fromUserPlaylist: boolean
  ): number {
    let score = 50;
    const lowerText = `${track.name} ${track.album}`.toLowerCase();

    if (fromUserPlaylist) score += 15;

    for (const avoid of vibe.avoidKeywords) {
      if (lowerText.includes(avoid)) score -= 30;
    }

    if (vibe.preferInstrumental) {
      if (lowerText.includes("instrumental") || lowerText.includes("ambient") || lowerText.includes("piano")) {
        score += 12;
      }
      if (track.explicit) score -= 20;
    }

    const matchesFavoriteArtist = track.artists.some((artist) =>
      favoriteArtists.includes(artist.toLowerCase())
    );
    if (matchesFavoriteArtist) score += 20;

    if (track.popularity >= 25 && track.popularity <= 85) score += 8;

    score += Math.random() * 6;
    return score;
  }
}
