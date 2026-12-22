import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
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

function checkSecretsHygiene() {
  const secretPatterns = [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bghp_[A-Za-z0-9]{20,}\b/,
    /\bsk_live_[A-Za-z0-9]{16,}\b/,
  ];
  const textExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".json", ".yml", ".yaml", ".md", ".html", ".env"]);
  const files = walkFiles(ROOT);
  for (const file of files) {
    if (file.endsWith("/.env") || file.endsWith("\\.env")) {
      throw new Error(`Committed .env file detected: ${file}`);
    }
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

checkWebDemoOffline();
checkMobileDemoGuard();
checkReleaseGateBehavior();
checkSecretsHygiene();
console.log("Security & release-gate checks passed.");
