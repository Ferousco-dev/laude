import assert from "node:assert/strict";
import test from "node:test";
import { Logger } from "../src/config/logger.js";
import { LaudeDatabase } from "../src/db/database.js";
import { ContextEngine, type ActiveVibe } from "../src/engines/context.js";
import { MusicIntelligenceEngine } from "../src/engines/music-intelligence.js";
import { PlaybackEngine } from "../src/engines/playback.js";
import { PreferenceEngine } from "../src/engines/preferences.js";
import { IntelligentQueueEngine } from "../src/engines/queue.js";
import { TransitionEngine } from "../src/engines/transition.js";
import { makeTrack, MockSpotifyProvider } from "./mock-spotify.js";

function makeVibe(overrides: Partial<ActiveVibe> = {}): ActiveVibe {
  return {
    name: overrides.name ?? "Late Night Cooking",
    searchQueries: overrides.searchQueries ?? ["afrobeats acoustic", "warm soul groove"],
    targetVolume: overrides.targetVolume ?? null,
    avoidKeywords: overrides.avoidKeywords ?? [],
    preferInstrumental: overrides.preferInstrumental ?? false,
    reason: overrides.reason ?? null,
    updatedAt: Date.now()
  };
}

function createTestHarness() {
  const db = new LaudeDatabase(":memory:");
  const logger = new Logger("error");
  const spotify = new MockSpotifyProvider();
  const preferences = new PreferenceEngine(db);
  const context = new ContextEngine(preferences);
  const playback = new PlaybackEngine(spotify, preferences, logger);
  const musicIntelligence = new MusicIntelligenceEngine(spotify, preferences, logger);
  const queue = new IntelligentQueueEngine(playback, musicIntelligence, context, preferences, logger, {
    minQueueSize: 3,
    pollIntervalMs: 60_000
  });
  const transitions = new TransitionEngine(
    playback,
    musicIntelligence,
    queue,
    context,
    logger,
    async () => {}
  );
  return { db, spotify, preferences, context, playback, musicIntelligence, queue, transitions };
}

test("ContextEngine stores any freeform vibe decided by Claude without hardcoded mode lists", () => {
  const { db, context } = createTestHarness();
  try {
    const saved = context.setActiveVibe({
      name: "Cooking Jollof at 9PM",
      searchQueries: ["afrobeats classic groove", "highlife warm vibe"],
      targetVolume: 65,
      avoidKeywords: ["sad"],
      preferInstrumental: false,
      reason: "User is cooking dinner"
    });
    assert.equal(saved.name, "Cooking Jollof at 9PM");
    assert.deepEqual(context.getActiveVibe().searchQueries, [
      "afrobeats classic groove",
      "highlife warm vibe"
    ]);
    assert.equal(context.getCurrentMode(), "Cooking Jollof at 9PM");
  } finally {
    db.close();
  }
});

test("MusicIntelligenceEngine excludes disliked and explicit tracks and avoids repeating artists", async () => {
  const { db, spotify, preferences, musicIntelligence } = createTestHarness();
  try {
    spotify.catalog = [
      makeTrack({ id: "t1", name: "Disliked Song", artists: ["Artist A"] }),
      makeTrack({ id: "t2", name: "Explicit Song", artists: ["Artist B"], explicit: true }),
      makeTrack({ id: "t3", name: "Ambient Focus 1", artists: ["Artist C"] }),
      makeTrack({ id: "t4", name: "Ambient Focus 2", artists: ["Artist C"] }),
      makeTrack({ id: "t5", name: "Soft Piano", artists: ["Artist D"] }),
      makeTrack({ id: "t6", name: "Calm Waves", artists: ["Artist E"] })
    ];

    preferences.dislikeTrack("t1", "Disliked Song", "Artist A");
    preferences.setSetting("explicitAllowed", false);

    const picked = await musicIntelligence.selectTracks({
      vibe: makeVibe({ name: "Deep Focus", preferInstrumental: true }),
      count: 3
    });
    const ids = picked.map((t) => t.id);

    assert.equal(picked.length, 3);
    assert.equal(ids.includes("t1"), false);
    assert.equal(ids.includes("t2"), false);

    const uniqueArtists = new Set(picked.map((t) => t.artists[0]));
    assert.equal(uniqueArtists.size, 3);
  } finally {
    db.close();
  }
});

test("IntelligentQueueEngine single-flight guard prevents duplicate queueing under concurrent ticks", async () => {
  const { db, spotify, queue } = createTestHarness();
  try {
    spotify.searchDelayMs = 20;
    spotify.catalog = [
      makeTrack({ id: "q1", artists: ["A1"] }),
      makeTrack({ id: "q2", artists: ["A2"] }),
      makeTrack({ id: "q3", artists: ["A3"] }),
      makeTrack({ id: "q4", artists: ["A4"] }),
      makeTrack({ id: "q5", artists: ["A5"] })
    ];

    const vibe = makeVibe({ name: "Focus" });
    await Promise.all([
      queue.ensureQueueFilled(vibe),
      queue.ensureQueueFilled(vibe),
      queue.ensureQueueFilled(vibe),
      queue.ensureQueueFilled(vibe),
      queue.ensureQueueFilled(vibe)
    ]);

    assert.equal(spotify.queuedUris.length, 3);
    assert.equal(new Set(spotify.queuedUris).size, 3);
  } finally {
    queue.stopMonitoring();
    db.close();
  }
});

test("TransitionEngine gradually lowers volume and respects non-interrupting switches", async () => {
  const { db, spotify, transitions, queue } = createTestHarness();
  try {
    spotify.catalog = [
      makeTrack({ id: "s1", name: "Soft Sleep Piano 1", artists: ["Sleep A"] }),
      makeTrack({ id: "s2", name: "Soft Sleep Piano 2", artists: ["Sleep B"] }),
      makeTrack({ id: "s3", name: "Soft Sleep Piano 3", artists: ["Sleep C"] }),
      makeTrack({ id: "s4", name: "Soft Sleep Piano 4", artists: ["Sleep D"] })
    ];

    spotify.devices[0]!.volumePercent = 70;
    spotify.playbackState = {
      isPlaying: true,
      progressMs: 40_000,
      track: makeTrack({ id: "current", name: "Current Song", artists: ["Now"] }),
      device: spotify.devices[0]!,
      shuffleState: false,
      repeatState: "off"
    };

    const result = await transitions.transitionToVibe({
      vibe: "Going to Sleep",
      searchQueries: ["soft nocturnal piano", "calm sleep ambient"],
      targetVolume: 15,
      interruptCurrent: false,
      fadeSteps: 4,
      fadeStepDelayMs: 0
    });

    assert.equal(result.vibe, "Going to Sleep");
    assert.equal(result.interrupted, false);
    assert.equal(result.startedTrack, null);
    assert.equal(result.queuedTracks.length, 3);
    assert.equal(spotify.playedUris.length, 0);
    assert.equal(spotify.queuedUris.length, 3);

    assert.equal(spotify.volumeHistory.length, 4);
    assert.equal(spotify.volumeHistory[spotify.volumeHistory.length - 1], 15);
    for (let i = 1; i < spotify.volumeHistory.length; i += 1) {
      assert.ok(spotify.volumeHistory[i]! <= spotify.volumeHistory[i - 1]!);
    }
  } finally {
    transitions.cancelActiveRoutines();
    queue.stopMonitoring();
    db.close();
  }
});

test("MusicIntelligenceEngine blends matching user playlists into dynamic vibe selection", async () => {
  const { db, spotify, musicIntelligence } = createTestHarness();
  try {
    spotify.playlists = [
      { id: "pl-cook", name: "Sunday Cooking Vibes", description: "Afrobeats kitchen", trackCount: 2 }
    ];
    spotify.playlistTracks["pl-cook"] = [
      makeTrack({ id: "pl1", name: "Kitchen Groove 1", artists: ["Fav Chef"] }),
      makeTrack({ id: "pl2", name: "Kitchen Groove 2", artists: ["Fav Soul"] })
    ];
    spotify.catalog = [
      makeTrack({ id: "s1", name: "Search Result 1", artists: ["Search A"], popularity: 40 }),
      makeTrack({ id: "s2", name: "Search Result 2", artists: ["Search B"], popularity: 40 })
    ];

    const picked = await musicIntelligence.selectTracks({
      vibe: makeVibe({ name: "Cooking Dinner", searchQueries: ["afrobeats kitchen groove"] }),
      count: 3
    });
    const ids = picked.map((t) => t.id);
    assert.ok(ids.includes("pl1"));
    assert.ok(ids.includes("pl2"));
  } finally {
    db.close();
  }
});

test("IntelligentQueueEngine adapts DJ selection after 2 consecutive skips", async () => {
  const { db, spotify, queue } = createTestHarness();
  try {
    spotify.catalog = [
      makeTrack({ id: "k1", artists: ["K1"] }),
      makeTrack({ id: "k2", artists: ["K2"] }),
      makeTrack({ id: "k3", artists: ["K3"] }),
      makeTrack({ id: "k4", artists: ["K4"] })
    ];

    const vibe = makeVibe({ name: "High Energy", searchQueries: ["rap hype", "afrobeats club"] });
    const first = await queue.handleUserSkip(vibe);
    assert.equal(first.adapted, false);

    const second = await queue.handleUserSkip(vibe);
    assert.equal(second.adapted, true);
    assert.equal(queue.getStatus().consecutiveSkips, 0);
  } finally {
    queue.stopMonitoring();
    db.close();
  }
});
