#!/usr/bin/env node
/**
 * Project AURA — Synthetic Messaging Load-Test Harness (T19)
 *
 * Targets a local or explicitly opted-in staging API (`AURA_LOAD_TARGET_URL`).
 * Refuses non-local/public URLs unless `AURA_LOAD_ALLOW_STAGING=true`.
 *
 * Usage:
 *   node tests/load/messaging-load.mjs --dry-run
 *   node tests/load/messaging-load.mjs --dry-run --profile=500
 *   AURA_LOAD_TARGET_URL=http://127.0.0.1:4000/v1 \
 *     AURA_LOAD_AUTH_TOKEN=<jwt> \
 *     AURA_LOAD_CONVERSATION_ID=<uuid> \
 *     AURA_LOAD_SENDER_DEVICE_ID=<uuid> \
 *     node tests/load/messaging-load.mjs --profile=100
 */

import { randomBytes, randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

export const SLO_TARGETS = Object.freeze({
  ackLatencyP95Ms: 500,
  maxAckedLossCount: 0,
  maxErrorRate: 0.005, // 0.5% soft budget for transient load spikes; release gate requires 0 lost ACKed messages
});

export const LOAD_PROFILES = Object.freeze({
  "100": Object.freeze({
    name: "100-clients-10mps-15m",
    clients: 100,
    rateMsgPerSec: 10,
    durationSec: 15 * 60,
  }),
  "500": Object.freeze({
    name: "500-clients-50mps-15m",
    clients: 500,
    rateMsgPerSec: 50,
    durationSec: 15 * 60,
  }),
});

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLocalTargetUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid AURA_LOAD_TARGET_URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol in AURA_LOAD_TARGET_URL: "${parsed.protocol}"`);
  }
  const host = parsed.hostname.toLowerCase();
  return LOCAL_HOSTNAMES.has(host) || host.endsWith(".local");
}

export function assertTargetUrlAllowed(rawUrl, allowStaging) {
  const isLocal = isLocalTargetUrl(rawUrl);
  if (!isLocal && !allowStaging) {
    throw new Error(
      `Refusing to run load test against non-local/public URL "${rawUrl}". ` +
        `Set AURA_LOAD_ALLOW_STAGING=true only for an authorized staging environment.`
    );
  }
  return new URL(rawUrl);
}

export function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const clamped = Math.min(100, Math.max(0, p));
  const index = Math.ceil((clamped / 100) * sortedValues.length) - 1;
  return sortedValues[Math.max(0, Math.min(sortedValues.length - 1, index))];
}

export function summarizeResults({
  profile,
  targetUrl,
  dryRun,
  sentCount,
  ackedIds,
  errorCount,
  latenciesMs,
  ackedLostCount,
}) {
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const totalAttempted = sentCount;
  const ackedCount = ackedIds.length;
  const errorRate = totalAttempted > 0 ? errorCount / totalAttempted : 0;
  const p50Ms = Number(percentile(sorted, 50).toFixed(2));
  const p95Ms = Number(percentile(sorted, 95).toFixed(2));
  const p99Ms = Number(percentile(sorted, 99).toFixed(2));

  const checks = {
    ackP95WithinSlo: p95Ms <= SLO_TARGETS.ackLatencyP95Ms,
    zeroAckedLoss: ackedLostCount <= SLO_TARGETS.maxAckedLossCount,
    errorRateWithinBudget: errorRate <= SLO_TARGETS.maxErrorRate,
  };

  return {
    mode: dryRun ? "dry-run" : "live",
    profile: profile.name,
    targetUrl,
    config: {
      clients: profile.clients,
      rateMsgPerSec: profile.rateMsgPerSec,
      durationSec: profile.durationSec,
      plannedMessages: profile.rateMsgPerSec * profile.durationSec,
    },
    metrics: {
      attemptedMessages: totalAttempted,
      ackedMessages: ackedCount,
      errorCount,
      errorRate: Number(errorRate.toFixed(6)),
      ackedLostCount,
      ackLatencyMs: {
        p50: p50Ms,
        p95: p95Ms,
        p99: p99Ms,
      },
    },
    sloTargets: SLO_TARGETS,
    sloChecks: checks,
    passed: checks.ackP95WithinSlo && checks.zeroAckedLoss && checks.errorRateWithinBudget,
  };
}

function buildSyntheticEnvelope(conversationId, senderDeviceId, clientMsgId) {
  return {
    conversationId,
    senderDeviceId,
    clientMsgId,
    cipherVersion: "alpha-envelope-v1",
    keyId: "load-test-key-v1",
    nonceB64: randomBytes(12).toString("base64"),
    authTagB64: randomBytes(16).toString("base64"),
    ciphertextB64: randomBytes(96).toString("base64"),
  };
}

function parsePositiveInt(raw, fallback, label) {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer for ${label}: "${raw}"`);
  }
  return parsed;
}

function resolveProfile(profileFlag, env) {
  const key = String(profileFlag || env.AURA_LOAD_PROFILE || "100");
  const base = LOAD_PROFILES[key];
  if (!base) {
    throw new Error(`Unknown profile "${key}". Expected one of: ${Object.keys(LOAD_PROFILES).join(", ")}`);
  }
  return {
    name: base.name,
    clients: parsePositiveInt(env.AURA_LOAD_CLIENTS, base.clients, "AURA_LOAD_CLIENTS"),
    rateMsgPerSec: parsePositiveInt(env.AURA_LOAD_RATE_MPS, base.rateMsgPerSec, "AURA_LOAD_RATE_MPS"),
    durationSec: parsePositiveInt(env.AURA_LOAD_DURATION_SEC, base.durationSec, "AURA_LOAD_DURATION_SEC"),
  };
}

function runDrySimulation(profile, targetUrl) {
  // Deterministic synthetic latency sample for CI/syntax verification (no network I/O).
  const sampleSize = Math.min(200, Math.max(20, profile.clients));
  const latenciesMs = [];
  const ackedIds = [];
  for (let i = 0; i < sampleSize; i += 1) {
    const simulatedLatency = 42 + ((i * 19) % 210);
    latenciesMs.push(simulatedLatency);
    ackedIds.push(`dry-run-${i}`);
  }
  return summarizeResults({
    profile,
    targetUrl,
    dryRun: true,
    sentCount: sampleSize,
    ackedIds,
    errorCount: 0,
    latenciesMs,
    ackedLostCount: 0,
  });
}

async function verifySyncedMessages(baseUrl, headers, conversationId, ackedClientMsgIds) {
  if (!ackedClientMsgIds.length) return 0;
  const seen = new Set();
  let afterSeq = 0;
  const limit = 200;

  while (true) {
    const syncUrl = new URL("messages/sync", baseUrl);
    syncUrl.searchParams.set("conversationId", conversationId);
    syncUrl.searchParams.set("afterSeq", String(afterSeq));
    syncUrl.searchParams.set("limit", String(limit));

    const res = await fetch(syncUrl, { headers });
    if (!res.ok) {
      throw new Error(`Sync verification failed with HTTP ${res.status} at afterSeq=${afterSeq}`);
    }
    const payload = await res.json();
    const events = Array.isArray(payload?.events) ? payload.events : [];
    if (!events.length) break;

    let maxSeq = afterSeq;
    for (const evt of events) {
      const seq = Number(evt?.seq ?? 0);
      if (seq > maxSeq) maxSeq = seq;
      const clientMsgId = evt?.payload?.clientMsgId ?? evt?.clientMsgId;
      if (typeof clientMsgId === "string") seen.add(clientMsgId);
    }
    if (maxSeq <= afterSeq || events.length < limit) break;
    afterSeq = maxSeq;
  }

  let lost = 0;
  for (const id of ackedClientMsgIds) {
    if (!seen.has(id)) lost += 1;
  }
  return lost;
}

async function runLiveLoad(profile, targetUrl, env) {
  const token = env.AURA_LOAD_AUTH_TOKEN?.trim();
  const conversationId = env.AURA_LOAD_CONVERSATION_ID?.trim();
  const senderDeviceId = env.AURA_LOAD_SENDER_DEVICE_ID?.trim();

  if (!token || !conversationId || !senderDeviceId) {
    throw new Error(
      "Live mode requires AURA_LOAD_AUTH_TOKEN, AURA_LOAD_CONVERSATION_ID, and AURA_LOAD_SENDER_DEVICE_ID."
    );
  }

  const normalizedBase = targetUrl.href.endsWith("/") ? targetUrl.href : `${targetUrl.href}/`;
  const sendUrl = new URL("messages", normalizedBase);
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
  };

  const totalMessages = profile.rateMsgPerSec * profile.durationSec;
  const intervalMs = 1000 / profile.rateMsgPerSec;
  const latenciesMs = [];
  const ackedIds = [];
  const inFlight = new Set();
  let sentCount = 0;
  let errorCount = 0;

  const startMs = Date.now();
  for (let i = 0; i < totalMessages; i += 1) {
    const scheduledAt = startMs + i * intervalMs;
    const waitMs = scheduledAt - Date.now();
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }

    const clientMsgId = randomUUID();
    const envelope = buildSyntheticEnvelope(conversationId, senderDeviceId, clientMsgId);
    sentCount += 1;

    const reqPromise = (async () => {
      const reqStart = performance.now();
      try {
        const res = await fetch(sendUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(envelope),
        });
        const elapsed = performance.now() - reqStart;
        if (res.ok) {
          latenciesMs.push(elapsed);
          ackedIds.push(clientMsgId);
        } else {
          errorCount += 1;
        }
      } catch {
        errorCount += 1;
      }
    })();

    inFlight.add(reqPromise);
    reqPromise.finally(() => inFlight.delete(reqPromise));

    if (inFlight.size >= profile.clients) {
      await Promise.race(inFlight);
    }
  }

  await Promise.all(inFlight);
  const ackedLostCount = await verifySyncedMessages(normalizedBase, headers, conversationId, ackedIds);

  return summarizeResults({
    profile,
    targetUrl: normalizedBase,
    dryRun: false,
    sentCount,
    ackedIds,
    errorCount,
    latenciesMs,
    ackedLostCount,
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      profile: { type: "string", default: "100" },
    },
    strict: true,
  });

  const targetRaw = process.env.AURA_LOAD_TARGET_URL?.trim() || "http://127.0.0.1:4000/v1";
  const allowStaging = process.env.AURA_LOAD_ALLOW_STAGING === "true";
  const targetUrl = assertTargetUrlAllowed(targetRaw, allowStaging);
  const profile = resolveProfile(values.profile, process.env);

  const report = values["dry-run"]
    ? runDrySimulation(profile, targetUrl.href)
    : await runLiveLoad(profile, targetUrl, process.env);

  console.log(JSON.stringify(report, null, 2));

  if (!report.passed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[aura-load] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
