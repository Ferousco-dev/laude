import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
}

export function getCurrentVersion(): string {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(dir, "../../package.json"),
      path.resolve(dir, "../../../package.json")
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        const pkg = JSON.parse(fs.readFileSync(candidate, "utf8")) as { version?: string };
        if (typeof pkg.version === "string") return pkg.version;
      }
    }
  } catch {
    // Fall back to default version if package.json cannot be read.
  }
  return "0.1.1";
}

export function isNewerVersion(current: string, latest: string): boolean {
  const parse = (v: string) =>
    v
      .replace(/^v/, "")
      .split("-")[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(current);
  const b = parse(latest);
  for (let i = 0; i < 3; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (bv > av) return true;
    if (bv < av) return false;
  }
  return false;
}

export async function checkForUpdate(
  fetchImpl: typeof fetch = fetch
): Promise<UpdateCheckResult> {
  const currentVersion = getCurrentVersion();
  try {
    const res = await fetchImpl("https://registry.npmjs.org/laude-mcp/latest", {
      signal: AbortSignal.timeout(5_000)
    });
    if (!res.ok) {
      return { currentVersion, latestVersion: null, updateAvailable: false };
    }
    const data = (await res.json()) as { version?: string };
    const latestVersion = typeof data.version === "string" ? data.version : null;
    const updateAvailable =
      latestVersion !== null && isNewerVersion(currentVersion, latestVersion);
    return { currentVersion, latestVersion, updateAvailable };
  } catch {
    return { currentVersion, latestVersion: null, updateAvailable: false };
  }
}
