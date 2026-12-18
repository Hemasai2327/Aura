import assert from "node:assert/strict";
import { test } from "node:test";

// Mirrors the core logic in src/index.ts for zero-dependency Node 18 test execution
const AMBIGUITY_RULES = [
  { pattern: /^(k|ok|okay|kk|oky|alright|sure)\.?$/i, lang: "en", intents: ["agreeing", "calm", "busy"] },
  { pattern: /^(fine|whatever|do what you want)\.?$/i, lang: "en", intents: ["calm", "reassuring", "serious"] },
  { pattern: /^(achha|theek hai|thik hai|haan)\.?$/i, lang: "hinglish", intents: ["agreeing", "calm", "busy"] },
  { pattern: /^(sare|seri|ok di|ok da)\.?$/i, lang: "tanglish", intents: ["agreeing", "reassuring", "calm"] },
];
const CRISIS_RE = /\b(kill myself|want to die|end my life|self[- ]harm|hurt myself)\b/i;

function detect(draft, contactId, dismissals = {}) {
  const norm = draft.trim().toLowerCase().replace(/\s+/g, " ");
  if (!norm) return { isAmbiguous: false, safetyHold: false };
  if (CRISIS_RE.test(norm)) return { isAmbiguous: false, safetyHold: true };
  const rule = AMBIGUITY_RULES.find((r) => r.pattern.test(norm));
  if (!rule) return { isAmbiguous: false, safetyHold: false };
  const suppressed = (dismissals[`${contactId}::${norm}`] ?? 0) >= 3;
  return { isAmbiguous: !suppressed, suppressed, lang: rule.lang, intents: suppressed ? [] : rule.intents };
}

test("detects short English ambiguity", () => {
  const res = detect("Okay.", "ananya");
  assert.equal(res.isAmbiguous, true);
  assert.equal(res.lang, "en");
  assert.ok(res.intents.includes("agreeing"));
});

test("detects Hinglish and Tanglish micro-messages", () => {
  assert.equal(detect("theek hai", "rahul").lang, "hinglish");
  assert.equal(detect("sare", "karthik").lang, "tanglish");
});

test("suppresses locally after 3 dismissals for the same contact", () => {
  const res = detect("ok", "bestie", { "bestie::ok": 3 });
  assert.equal(res.isAmbiguous, false);
  assert.equal(res.suppressed, true);
});

test("safetyHold suppresses suggestions on crisis language", () => {
  const res = detect("I want to die", "peer");
  assert.equal(res.safetyHold, true);
  assert.equal(res.isAmbiguous, false);
});
