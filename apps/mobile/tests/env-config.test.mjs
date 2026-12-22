import assert from "node:assert/strict";
import { test } from "node:test";
import { getClientConfig } from "../src/config/env.ts";

test("getClientConfig supports LAN dev server in development", () => {
  const cfg = getClientConfig({
    NODE_ENV: "development",
    EXPO_PUBLIC_API_URL: "http://192.168.1.42:4000/v1",
    EXPO_PUBLIC_SOCKET_URL: "http://192.168.1.42:4000",
    EXPO_PUBLIC_DEMO_MODE: "false",
  });
  assert.deepEqual(cfg, {
    apiBaseUrl: "http://192.168.1.42:4000/v1",
    socketUrl: "http://192.168.1.42:4000",
    demo: false,
  });
});

test("getClientConfig rejects localhost and non-HTTPS/WSS in production", () => {
  assert.throws(
    () =>
      getClientConfig({
        NODE_ENV: "production",
        EXPO_PUBLIC_DEMO_MODE: "false",
      }),
    /EXPO_PUBLIC_API_URL/i
  );

  assert.throws(
    () =>
      getClientConfig({
        NODE_ENV: "production",
        EXPO_PUBLIC_API_URL: "https://localhost:4000/v1",
        EXPO_PUBLIC_SOCKET_URL: "wss://localhost:4000",
        EXPO_PUBLIC_DEMO_MODE: "false",
      }),
    /localhost/i
  );

  assert.throws(
    () =>
      getClientConfig({
        NODE_ENV: "production",
        EXPO_PUBLIC_API_URL: "http://api.aura.example/v1",
        EXPO_PUBLIC_SOCKET_URL: "wss://api.aura.example",
        EXPO_PUBLIC_DEMO_MODE: "false",
      }),
    /https/i
  );

  const prod = getClientConfig({
    NODE_ENV: "production",
    EXPO_PUBLIC_API_URL: "https://api.aura.example/v1",
    EXPO_PUBLIC_SOCKET_URL: "wss://api.aura.example",
    EXPO_PUBLIC_DEMO_MODE: "false",
  });
  assert.deepEqual(prod, {
    apiBaseUrl: "https://api.aura.example/v1",
    socketUrl: "wss://api.aura.example",
    demo: false,
  });
});

test("getClientConfig returns offline demo endpoints when EXPO_PUBLIC_DEMO_MODE=true", () => {
  const demo = getClientConfig({
    NODE_ENV: "production",
    EXPO_PUBLIC_DEMO_MODE: "true",
  });
  assert.deepEqual(demo, {
    apiBaseUrl: "offline://demo",
    socketUrl: "offline://demo",
    demo: true,
  });
});

test("getClientConfig rejects conflicting NODE_ENV=production and EXPO_PUBLIC_APP_ENV=development", () => {
  assert.throws(
    () =>
      getClientConfig({
        NODE_ENV: "production",
        EXPO_PUBLIC_APP_ENV: "development",
        EXPO_PUBLIC_DEMO_MODE: "false",
      }),
    /conflict|production|EXPO_PUBLIC_APP_ENV/i
  );
});

test("getClientConfig rejects IPv6 loopback [::1] in production", () => {
  assert.throws(
    () =>
      getClientConfig({
        NODE_ENV: "production",
        EXPO_PUBLIC_API_URL: "https://[::1]:4000/v1",
        EXPO_PUBLIC_SOCKET_URL: "wss://api.aura.example",
        EXPO_PUBLIC_DEMO_MODE: "false",
      }),
    /localhost/i
  );

  assert.throws(
    () =>
      getClientConfig({
        NODE_ENV: "production",
        EXPO_PUBLIC_API_URL: "https://api.aura.example/v1",
        EXPO_PUBLIC_SOCKET_URL: "wss://[::1]:4000",
        EXPO_PUBLIC_DEMO_MODE: "false",
      }),
    /localhost/i
  );
});
