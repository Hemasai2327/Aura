import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const MOBILE_ROOT = resolve(import.meta.dirname, "..");
const REPO_ROOT = resolve(MOBILE_ROOT, "../..");

test("mobile app.json documents on-device camera privacy guarantee", () => {
  const appJson = JSON.parse(readFileSync(resolve(MOBILE_ROOT, "app.json"), "utf8"));
  const cameraUsage = appJson.expo?.ios?.infoPlist?.NSCameraUsageDescription ?? "";
  assert.match(cameraUsage, /never leave your device/i);
});

test("mobile API and realtime clients enforce EXPO_PUBLIC_DEMO_MODE offline guard", () => {
  const clientSrc = readFileSync(resolve(MOBILE_ROOT, "src/api/client.ts"), "utf8");
  const socketSrc = readFileSync(resolve(MOBILE_ROOT, "src/api/socket.ts"), "utf8");
  assert.match(clientSrc, /EXPO_PUBLIC_DEMO_MODE/);
  assert.match(socketSrc, /EXPO_PUBLIC_DEMO_MODE/);
});

test("web-demo remains strictly offline with no live API requests", () => {
  const indexHtml = readFileSync(resolve(REPO_ROOT, "apps/web-demo/index.html"), "utf8");
  const deleteHtml = readFileSync(resolve(REPO_ROOT, "apps/web-demo/delete-account.html"), "utf8");
  for (const html of [indexHtml, deleteHtml]) {
    assert.equal(/\bfetch\s*\(/.test(html), false);
    assert.equal(/\blocalhost:4000\b/.test(html), false);
  }
});

test("mobile package.json test script passes --experimental-strip-types for Node 22.14 compatibility", () => {
  const pkg = JSON.parse(readFileSync(resolve(MOBILE_ROOT, "package.json"), "utf8"));
  assert.match(pkg.scripts?.test ?? "", /--experimental-strip-types/);
});
