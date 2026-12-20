import type { LaudeDatabase } from "../db/database.js";

export interface ListeningEntry {
  trackId: string;
  trackUri: string;
  trackName: string;
  artistName: string;
  mode: string;
  playedAt: number;
  skipped: boolean;
}

export interface DislikedTrack {
  trackId: string;
  trackName: string;
  artistName: string;
  reason: string | null;
  createdAt: number;
}

export interface UserPreferencesSummary {
  favoriteGenres: string[];
  favoriteArtists: string[];
  dislikedCount: number;
  defaultVolume: number | null;
  explicitAllowed: boolean;
  noRepeatHistoryCount: number;
}

const DEFAULT_NO_REPEAT_HISTORY_COUNT = 50;
const MAX_NO_REPEAT_HISTORY_COUNT = 500;
const MAX_HISTORY_ROWS = 1000;
const HISTORY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export class PreferenceEngine {
  constructor(private readonly database: LaudeDatabase) {}

  addFavoriteGenre(genre: string, weight = 1): void {
    const normalized = genre.trim().toLowerCase();
    if (!normalized) return;
    const clampedWeight = Math.max(1, Math.min(5, Math.round(weight)));
    this.database.db
      .prepare(
        `INSERT INTO favorite_genres (genre, weight, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(genre) DO UPDATE SET weight = excluded.weight`
      )
      .run(normalized, clampedWeight, Date.now());
  }

  removeFavoriteGenre(genre: string): boolean {
    const normalized = genre.trim().toLowerCase();
    const result = this.database.db
      .prepare("DELETE FROM favorite_genres WHERE genre = ?")
      .run(normalized);
    return Number(result.changes) > 0;
  }

  getFavoriteGenres(): Array<{ genre: string; weight: number }> {
    const rows = this.database.db
      .prepare("SELECT genre, weight FROM favorite_genres ORDER BY weight DESC, genre ASC")
      .all() as Array<{ genre: string; weight: number }>;
    return rows;
  }

  addFavoriteArtist(artistName: string, spotifyArtistId: string | null = null): void {
    const normalized = artistName.trim();
    if (!normalized) return;
    this.database.db
      .prepare(
        `INSERT INTO favorite_artists (artist_name, spotify_artist_id, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(artist_name) DO UPDATE SET spotify_artist_id = COALESCE(excluded.spotify_artist_id, favorite_artists.spotify_artist_id)`
      )
      .run(normalized, spotifyArtistId, Date.now());
  }

  removeFavoriteArtist(artistName: string): boolean {
    const result = this.database.db
      .prepare("DELETE FROM favorite_artists WHERE LOWER(artist_name) = LOWER(?)")
      .run(artistName.trim());
    return Number(result.changes) > 0;
  }

  getFavoriteArtists(): Array<{ artistName: string; spotifyArtistId: string | null }> {
    const rows = this.database.db
      .prepare("SELECT artist_name, spotify_artist_id FROM favorite_artists ORDER BY artist_name ASC")
      .all() as Array<{ artist_name: string; spotify_artist_id: string | null }>;
    return rows.map((row) => ({
      artistName: row.artist_name,
      spotifyArtistId: row.spotify_artist_id
    }));
  }

  dislikeTrack(trackId: string, trackName: string, artistName: string, reason?: string): void {
    this.database.db
      .prepare(
        `INSERT INTO disliked_tracks (track_id, track_name, artist_name, reason, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(track_id) DO UPDATE SET reason = COALESCE(excluded.reason, disliked_tracks.reason)`
      )
      .run(trackId, trackName, artistName, reason ?? null, Date.now());
  }

  removeDislikedTrack(trackId: string): boolean {
    const result = this.database.db
      .prepare("DELETE FROM disliked_tracks WHERE track_id = ?")
      .run(trackId);
    return Number(result.changes) > 0;
  }

  isTrackDisliked(trackId: string): boolean {
    const row = this.database.db
      .prepare("SELECT 1 AS found FROM disliked_tracks WHERE track_id = ?")
      .get(trackId) as { found: number } | undefined;
    return row !== undefined;
  }

  getDislikedTrackIds(): Set<string> {
    const rows = this.database.db
      .prepare("SELECT track_id FROM disliked_tracks")
      .all() as Array<{ track_id: string }>;
    return new Set(rows.map((r) => r.track_id));
  }

  listDislikedTracks(limit = 50): DislikedTrack[] {
    const rows = this.database.db
      .prepare(
        "SELECT track_id, track_name, artist_name, reason, created_at FROM disliked_tracks ORDER BY created_at DESC LIMIT ?"
      )
      .all(limit) as Array<{
      track_id: string;
      track_name: string;
      artist_name: string;
      reason: string | null;
      created_at: number;
    }>;
    return rows.map((row) => ({
      trackId: row.track_id,
      trackName: row.track_name,
      artistName: row.artist_name,
      reason: row.reason,
      createdAt: row.created_at
    }));
  }

  recordPlay(entry: Omit<ListeningEntry, "playedAt"> & { playedAt?: number }): void {
    const now = entry.playedAt ?? Date.now();
    this.database.db
      .prepare(
        `INSERT INTO listening_history (track_id, track_uri, track_name, artist_name, mode, played_at, skipped)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.trackId,
        entry.trackUri,
        entry.trackName,
        entry.artistName,
        entry.mode,
        now,
        entry.skipped ? 1 : 0
      );
    this.pruneOldHistory(now);
  }

  getNoRepeatHistoryCount(): number {
    const raw = this.getSetting<number>("noRepeatHistoryCount", DEFAULT_NO_REPEAT_HISTORY_COUNT);
    if (!Number.isFinite(raw)) return DEFAULT_NO_REPEAT_HISTORY_COUNT;
    return Math.max(1, Math.min(MAX_NO_REPEAT_HISTORY_COUNT, Math.round(raw)));
  }

  setNoRepeatHistoryCount(count: number): number {
    const clamped = Math.max(1, Math.min(MAX_NO_REPEAT_HISTORY_COUNT, Math.round(count)));
    this.setSetting("noRepeatHistoryCount", clamped);
    return clamped;
  }

  getLastPlayedTrackIds(limit?: number): Set<string> {
    const count = limit !== undefined ? Math.max(0, Math.round(limit)) : this.getNoRepeatHistoryCount();
    if (count === 0) return new Set();
    const rows = this.database.db
      .prepare(
        `SELECT track_id
         FROM listening_history
         ORDER BY played_at DESC, id DESC
         LIMIT ?`
      )
      .all(count) as Array<{ track_id: string }>;
    return new Set(rows.map((r) => r.track_id));
  }

  getRecentTrackIds(withinMs = 4 * 60 * 60 * 1000, limit = 100): Set<string> {
    const cutoff = Date.now() - withinMs;
    const rows = this.database.db
      .prepare(
        `SELECT DISTINCT track_id
         FROM listening_history
         WHERE played_at >= ?
         ORDER BY played_at DESC
         LIMIT ?`
      )
      .all(cutoff, limit) as Array<{ track_id: string }>;
    return new Set(rows.map((r) => r.track_id));
  }

  getRecentHistory(limit = 20): ListeningEntry[] {
    const rows = this.database.db
      .prepare(
        `SELECT track_id, track_uri, track_name, artist_name, mode, played_at, skipped
         FROM listening_history
         ORDER BY played_at DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      track_id: string;
      track_uri: string;
      track_name: string;
      artist_name: string;
      mode: string;
      played_at: number;
      skipped: number;
    }>;
    return rows.map((r) => ({
      trackId: r.track_id,
      trackUri: r.track_uri,
      trackName: r.track_name,
      artistName: r.artist_name,
      mode: r.mode,
      playedAt: r.played_at,
      skipped: r.skipped === 1
    }));
  }

  setSetting(key: string, value: unknown): void {
    this.database.db
      .prepare(
        `INSERT INTO preferences (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), Date.now());
  }

  getSetting<T>(key: string, fallback: T): T {
    const row = this.database.db
      .prepare("SELECT value_json FROM preferences WHERE key = ?")
      .get(key) as { value_json: string } | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  setState(key: string, value: unknown): void {
    this.database.db
      .prepare(
        `INSERT INTO app_state (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), Date.now());
  }

  getState<T>(key: string, fallback: T): T {
    const row = this.database.db
      .prepare("SELECT value_json FROM app_state WHERE key = ?")
      .get(key) as { value_json: string } | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  getSummary(): UserPreferencesSummary {
    const genres = this.getFavoriteGenres().map((g) => g.genre);
    const artists = this.getFavoriteArtists().map((a) => a.artistName);
    const dislikedRow = this.database.db
      .prepare("SELECT COUNT(*) AS count FROM disliked_tracks")
      .get() as { count: number };
    return {
      favoriteGenres: genres,
      favoriteArtists: artists,
      dislikedCount: dislikedRow.count,
      defaultVolume: this.getSetting<number | null>("defaultVolume", null),
      explicitAllowed: this.getSetting<boolean>("explicitAllowed", true),
      noRepeatHistoryCount: this.getNoRepeatHistoryCount()
    };
  }

  private pruneOldHistory(now: number): void {
    const cutoff = now - HISTORY_RETENTION_MS;
    this.database.db.prepare("DELETE FROM listening_history WHERE played_at < ?").run(cutoff);
    this.database.db
      .prepare(
        `DELETE FROM listening_history
         WHERE id NOT IN (
           SELECT id FROM listening_history ORDER BY played_at DESC LIMIT ?
         )`
      )
      .run(MAX_HISTORY_ROWS);
  }
}
