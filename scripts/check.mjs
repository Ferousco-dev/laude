import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "src");
const TEST_DIR = path.join(ROOT, "tests");

const failures = [];

function walk(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, files);
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".mjs")) {
      files.push(full);
    }
  }
  return files;
}

const srcFiles = walk(SRC_DIR);
const allCodeFiles = [...srcFiles, ...walk(TEST_DIR)];

const bannedInSrc = [
  { regex: /:\s*any\b|\bas\s+any\b|<any>/g, rule: "ARCH-3", msg: "Avoid 'any' in strict TypeScript" },
  { regex: /@ts-ignore|@ts-nocheck/g, rule: "ARCH-3", msg: "Do not suppress TypeScript errors" },
  { regex: /\bTODO\b|\bFIXME\b/g, rule: "ARCH-5", msg: "Remove TODO/FIXME before merging" },
  { regex: /npx\s+-y\s+laude(?:\s|['"`])/g, rule: "DOC-3", msg: "Use 'npx -y laude-mcp' (package name is laude-mcp, not laude)" },
  { regex: /\bconsole\.log\s*\(/g, rule: "ERR-3", msg: "Never use console.log (breaks MCP stdio). Use logger or process.stderr" }
];

const secretPatterns = [
  { regex: /BQA[A-Za-z0-9_-]{30,}/g, rule: "SEC-1", msg: "Possible Spotify access token" },
  { regex: /sk-[A-Za-z0-9]{20,}/g, rule: "SEC-1", msg: "Possible API secret key" },
  { regex: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/g, rule: "SEC-1", msg: "Private key material" }
];

for (const file of srcFiles) {
  const rel = path.relative(ROOT, file);
  const text = fs.readFileSync(file, "utf8");
  const isCli = rel.startsWith(path.join("src", "cli"));

  for (const check of bannedInSrc) {
    if (check.rule === "ERR-3" && isCli) continue;
    if (check.regex.test(text)) {
      failures.push(`[${check.rule}] ${rel}: ${check.msg}`);
    }
    check.regex.lastIndex = 0;
  }
}

for (const file of allCodeFiles) {
  const rel = path.relative(ROOT, file);
  const text = fs.readFileSync(file, "utf8");
  for (const check of secretPatterns) {
    if (check.regex.test(text)) {
      failures.push(`[${check.rule}] ${rel}: ${check.msg}`);
    }
    check.regex.lastIndex = 0;
  }
}

try {
  execFileSync(path.join(ROOT, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.test.json", "--noEmit"], {
    cwd: ROOT,
    stdio: "inherit"
  });
} catch {
  failures.push("[ARCH-3] TypeScript type check failed");
}

if (failures.length > 0) {
  process.stderr.write("\nCheck failed:\n");
  for (const item of failures) {
    process.stderr.write(`  - ${item}\n`);
  }
  process.exit(1);
}

process.stdout.write("All checks passed.\n");
