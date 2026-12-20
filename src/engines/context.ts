import type { PreferenceEngine } from "./preferences.js";

export interface ActiveVibe {
  name: string;
  searchQueries: string[];
  targetVolume: number | null;
  avoidKeywords: string[];
  preferInstrumental: boolean;
  reason: string | null;
  updatedAt: number;
}

const DEFAULT_VIBE: ActiveVibe = {
  name: "Listening",
  searchQueries: ["chill instrumental"],
  targetVolume: null,
  avoidKeywords: [],
  preferInstrumental: false,
  reason: null,
  updatedAt: 0
};

export class ContextEngine {
  constructor(private readonly preferences: PreferenceEngine) {}

  getActiveVibe(): ActiveVibe {
    const saved = this.preferences.getState<Partial<ActiveVibe> | null>("activeVibe", null);
    if (!saved || typeof saved.name !== "string" || !Array.isArray(saved.searchQueries)) {
      return { ...DEFAULT_VIBE };
    }
    return {
      name: saved.name,
      searchQueries: saved.searchQueries.filter((q): q is string => typeof q === "string" && q.trim().length > 0),
      targetVolume: typeof saved.targetVolume === "number" ? saved.targetVolume : null,
      avoidKeywords: Array.isArray(saved.avoidKeywords)
        ? saved.avoidKeywords.filter((k): k is string => typeof k === "string")
        : [],
      preferInstrumental: Boolean(saved.preferInstrumental),
      reason: typeof saved.reason === "string" ? saved.reason : null,
      updatedAt: typeof saved.updatedAt === "number" ? saved.updatedAt : Date.now()
    };
  }

  setActiveVibe(vibe: Omit<ActiveVibe, "updatedAt">): ActiveVibe {
    const cleanQueries = vibe.searchQueries
      .map((q) => q.trim())
      .filter((q) => q.length > 0)
      .slice(0, 6);

    const next: ActiveVibe = {
      name: vibe.name.trim() || "Custom Vibe",
      searchQueries: cleanQueries.length > 0 ? cleanQueries : [vibe.name.trim() || "music"],
      targetVolume: vibe.targetVolume,
      avoidKeywords: vibe.avoidKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean),
      preferInstrumental: vibe.preferInstrumental,
      reason: vibe.reason,
      updatedAt: Date.now()
    };

    this.preferences.setState("activeVibe", next);
    return next;
  }

  getCurrentMode(): string {
    return this.getActiveVibe().name;
  }
}
