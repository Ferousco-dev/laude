import crypto from "node:crypto";
import type { LogLevel } from "./env.js";

const LEVEL_ORDER: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3
};

const SENSITIVE_KEY_PATTERN = /(token|secret|password|authorization|cookie|code_verifier|code)/i;

function sanitizeFields(fields: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      clean[key] = "[redacted]";
      continue;
    }
    if (value instanceof Error) {
      clean[key] = { errorName: value.name };
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

export class Logger {
  private readonly minLevel: number;

  constructor(level: LogLevel = "info") {
    this.minLevel = LEVEL_ORDER[level];
  }

  private write(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
    if (LEVEL_ORDER[level] > this.minLevel) return;
    const entry = {
      ts: new Date().toISOString(),
      level,
      event,
      requestId: crypto.randomUUID(),
      ...sanitizeFields(fields)
    };
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.write("error", event, fields);
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.write("warn", event, fields);
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.write("info", event, fields);
  }

  debug(event: string, fields?: Record<string, unknown>): void {
    this.write("debug", event, fields);
  }
}
