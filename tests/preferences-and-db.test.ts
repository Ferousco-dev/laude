import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LaudeDatabase } from "../src/db/database.js";
import { PreferenceEngine } from "../src/engines/preferences.js";

test("SQLite migrations apply cleanly, persist preferences, and enforce owner-only permissions", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "laude-db-test-"));
  const dbPath = path.join(tempDir, "laude.db");

  try {
    const database = new LaudeDatabase(dbPath);
    const prefs = new PreferenceEngine(database);

    prefs.addFavoriteGenre("Afrobeats", 5);
    prefs.addFavoriteArtist("Burna Boy");
    prefs.dislikeTrack("t-bad", "Noisy Track", "Someone", "too loud");
    prefs.setSetting("explicitAllowed", false);
    prefs.recordPlay({
      trackId: "t-1",
      trackUri: "spotify:track:t-1",
      trackName: "Deep Drift",
      artistName: "Ambient Lab",
      mode: "deep_focus",
      skipped: false
    });

    const dirMode = fs.statSync(tempDir).mode & 0o777;
    const fileMode = fs.statSync(dbPath).mode & 0o777;
    assert.equal(dirMode, 0o700);
    assert.equal(fileMode, 0o600);

    database.close();

    // Reopen to confirm persistence and idempotent migrations.
    const reopened = new LaudeDatabase(dbPath);
    const reopenedPrefs = new PreferenceEngine(reopened);

    const summary = reopenedPrefs.getSummary();
    assert.deepEqual(summary.favoriteGenres, ["afrobeats"]);
    assert.deepEqual(summary.favoriteArtists, ["Burna Boy"]);
    assert.equal(summary.dislikedCount, 1);
    assert.equal(summary.explicitAllowed, false);
    assert.equal(reopenedPrefs.isTrackDisliked("t-bad"), true);
    assert.equal(reopenedPrefs.getRecentTrackIds().has("t-1"), true);

    reopened.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
