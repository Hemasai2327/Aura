import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertProductionReleaseGate } from "../apps/api/dist/config/release-gate.js";

const ROOT = resolve(import.meta.dirname, "..");

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === "dist" ||
      entry === ".git" ||
      entry === ".worktrees" ||
      entry === ".expo"
    ) {
      continue;
    }
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function listTrackedFiles(rootDir = ROOT) {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

export function findCommittedEnvFiles(relativePaths) {
  return relativePaths.filter((relPath) => {
    const name = basename(relPath);
    if (name === ".env.example") return false;
    return name === ".env" || name.startsWith(".env.");
  });
}

function checkWebDemoOffline() {
  const demoDir = resolve(ROOT, "apps/web-demo");
  const files = walkFiles(demoDir);
  const forbidden = [
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bnew\s+WebSocket\b/,
    /\blocalhost:4000\b/,
    /https?:\/\/[^\s"'`]*\/v1\b/,
  ];

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(content),
        false,
        `Demo file ${file} must not contain live API reference matching ${pattern}`
      );
    }
  }
}

function checkMobileDemoGuard() {
  const clientSrc = readFileSync(resolve(ROOT, "apps/mobile/src/api/client.ts"), "utf8");
  const socketSrc = readFileSync(resolve(ROOT, "apps/mobile/src/api/socket.ts"), "utf8");
  assert.match(clientSrc, /EXPO_PUBLIC_DEMO_MODE/);
  assert.match(socketSrc, /EXPO_PUBLIC_DEMO_MODE/);
}

function checkReleaseGateBehavior() {
  assert.throws(
    () =>
      assertProductionReleaseGate({
        NODE_ENV: "production",
        AURA_ALPHA_CRYPTO_MODE: "envelope-v1",
      }),
    /alpha crypto/i
  );

  assert.throws(
    () =>
      assertProductionReleaseGate({
        NODE_ENV: "production",
        AURA_CRYPTO_MODE: "libsignal-v1",
        AURA_ALLOW_DEV_AUTH: "true",
        AURA_AUTH_MODE: "jwt-verified",
        JWT_ACCESS_SECRET: "a_very_strong_random_access_secret_at_least_32_chars",
        JWT_REFRESH_SECRET: "a_very_strong_random_refresh_secret_at_least_32_chars",
      }),
    /dev auth/i
  );
}

export function checkSecretsHygiene(rootDir = ROOT) {
  const secretPatterns = [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bghp_[A-Za-z0-9]{20,}\b/,
    /\bsk_live_[A-Za-z0-9]{16,}\b/,
  ];
  const textExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".json", ".yml", ".yaml", ".md", ".html", ".env"]);

  const tracked = listTrackedFiles(rootDir);
  if (tracked !== null) {
    const committedEnv = findCommittedEnvFiles(tracked);
    if (committedEnv.length > 0) {
      throw new Error(`Committed .env file detected: ${committedEnv.join(", ")}`);
    }
  }

  const filesToScan = tracked !== null
    ? tracked.map((rel) => resolve(rootDir, rel)).filter((abs) => existsSync(abs))
    : walkFiles(rootDir);

  for (const file of filesToScan) {
    if (!textExtensions.has(extname(file))) continue;
    const content = readFileSync(file, "utf8");
    for (const pattern of secretPatterns) {
      assert.equal(
        pattern.test(content),
        false,
        `Potential secret material matching ${pattern} found in ${file}`
      );
    }
  }
}

export function runAllSecurityChecks() {
  checkWebDemoOffline();
  checkMobileDemoGuard();
  checkReleaseGateBehavior();
  checkSecretsHygiene();
  console.log("Security & release-gate checks passed.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runAllSecurityChecks();
}
