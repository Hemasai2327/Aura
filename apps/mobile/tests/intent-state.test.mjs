import assert from "node:assert/strict";
import { test } from "node:test";
import { detectAmbiguityLocally } from "@aura/emotion-context";
import {
  buildPayload,
  clearIntent,
  confirmIntent,
  createDraftIntent,
  dismissSuggestion,
  setSuggestedIntent,
  updateDraftText,
} from "../src/features/chat/intent-state.ts";

test("unconfirmed suggestion omits intent from buildPayload until explicitly accepted", () => {
  const initial = createDraftIntent();
  const suggested = setSuggestedIntent(initial, "busy", "ok", false);

  assert.equal(suggested.suggested, "busy");
  assert.equal(suggested.confirmed, undefined);

  const unconfirmedPayload = buildPayload("ok", suggested);
  assert.equal(unconfirmedPayload.text, "ok");
  assert.equal(unconfirmedPayload.intent, undefined);
  assert.equal("intent" in unconfirmedPayload, false);

  const accepted = confirmIntent(suggested, "busy", "suggestion_accepted");
  assert.equal(accepted.confirmed, "busy");
  assert.equal(accepted.source, "suggestion_accepted");

  const confirmedPayload = buildPayload("ok", accepted);
  assert.deepEqual(confirmedPayload, { text: "ok", intent: "busy" });
});

test("manual override wins over suggestion", () => {
  const suggested = setSuggestedIntent(createDraftIntent(), "busy", "ok", false);
  const manual = confirmIntent(suggested, "reassuring", "manual");

  assert.equal(manual.confirmed, "reassuring");
  assert.equal(manual.source, "manual");
  assert.equal(manual.suggested, undefined);

  const payload = buildPayload("ok", manual);
  assert.deepEqual(payload, { text: "ok", intent: "reassuring" });

  // A subsequent automatic suggestion never overwrites the manual choice
  const afterNewSuggestion = setSuggestedIntent(manual, "busy", "ok", false);
  assert.equal(afterNewSuggestion.confirmed, "reassuring");
  assert.equal(afterNewSuggestion.source, "manual");
  assert.deepEqual(buildPayload("ok", afterNewSuggestion), {
    text: "ok",
    intent: "reassuring",
  });
});

test("changing draft clears stale suggestion and stale accepted suggestion, preserves manual choice", () => {
  const suggested = setSuggestedIntent(createDraftIntent(), "busy", "ok", false);
  const sameDraft = updateDraftText(suggested, "  OK  ");
  assert.equal(sameDraft.suggested, "busy");

  const changedDraft = updateDraftText(suggested, "Thanks, see you at dinner!");
  assert.equal(changedDraft.suggested, undefined);
  assert.equal(changedDraft.confirmed, undefined);

  const accepted = confirmIntent(suggested, "busy", "suggestion_accepted");
  const changedAfterAccept = updateDraftText(accepted, "I will be right there");
  assert.equal(changedAfterAccept.confirmed, undefined);
  assert.equal(changedAfterAccept.source, undefined);

  const manual = confirmIntent(createDraftIntent(), "calm", "manual");
  const changedAfterManual = updateDraftText(manual, "Let us talk calmly tonight");
  assert.equal(changedAfterManual.confirmed, "calm");
  assert.equal(changedAfterManual.source, "manual");

  const cleared = clearIntent(changedAfterManual);
  assert.equal(cleared.confirmed, undefined);
  assert.equal(cleared.suggested, undefined);
});

test("safetyHold suppresses automatic expressive labels without blocking sending", () => {
  const crisisDraft = "I want to die";
  const analysis = detectAmbiguityLocally(crisisDraft, "peer-1");
  assert.equal(analysis.safetyHold, true);

  const priorSuggestion = setSuggestedIntent(createDraftIntent(), "joking", "ok", false);
  const held = setSuggestedIntent(priorSuggestion, "joking", crisisDraft, analysis.safetyHold);
  assert.equal(held.suggested, undefined);
  assert.equal(held.confirmed, undefined);

  const payload = buildPayload(crisisDraft, held);
  assert.deepEqual(payload, { text: crisisDraft });
  assert.equal("intent" in payload, false);

  // Even a previously accepted suggestion is cleared when safetyHold activates
  const accepted = confirmIntent(priorSuggestion, "joking", "suggestion_accepted");
  const heldAfterAccept = setSuggestedIntent(accepted, "joking", crisisDraft, true);
  assert.equal(heldAfterAccept.suggested, undefined);
  assert.equal(heldAfterAccept.confirmed, undefined);
  assert.deepEqual(buildPayload(crisisDraft, heldAfterAccept), { text: crisisDraft });
});

test("suppression triggers at exactly 3 dismissals per (contactId, normalizedPhrase) and does not bleed across contacts", () => {
  let suppression = { dismissals: {} };
  let state = setSuggestedIntent(createDraftIntent(), "busy", "Okay", false);

  // Dismissal 1
  const d1 = dismissSuggestion(state, "contact-a", "  OKAY ", suppression);
  suppression = d1.suppressionState;
  state = d1.state;
  assert.equal(state.suggested, undefined);
  assert.equal(d1.suppressed, false);
  assert.equal(suppression.dismissals["contact-a::okay"], 1);
  assert.equal(detectAmbiguityLocally("okay", "contact-a", suppression).suppressedByUser, false);

  // Dismissal 2
  const d2 = dismissSuggestion(
    setSuggestedIntent(state, "busy", "okay", false),
    "contact-a",
    "okay",
    suppression
  );
  suppression = d2.suppressionState;
  state = d2.state;
  assert.equal(d2.suppressed, false);
  assert.equal(suppression.dismissals["contact-a::okay"], 2);
  assert.equal(detectAmbiguityLocally("okay", "contact-a", suppression).suppressedByUser, false);

  // Dismissal 3 -> suppressed for contact-a on "okay"
  const d3 = dismissSuggestion(
    setSuggestedIntent(state, "busy", "OKAY", false),
    "contact-a",
    "OKAY",
    suppression
  );
  suppression = d3.suppressionState;
  assert.equal(d3.suppressed, true);
  assert.equal(suppression.dismissals["contact-a::okay"], 3);
  assert.equal(detectAmbiguityLocally("okay", "contact-a", suppression).suppressedByUser, true);
  assert.equal(detectAmbiguityLocally("okay", "contact-a", suppression).isAmbiguous, false);

  // Different contact is completely unaffected
  assert.equal(detectAmbiguityLocally("okay", "contact-b", suppression).suppressedByUser, false);
  assert.equal(detectAmbiguityLocally("okay", "contact-b", suppression).isAmbiguous, true);

  // Different phrase for the same contact is unaffected
  assert.equal(detectAmbiguityLocally("fine", "contact-a", suppression).suppressedByUser, false);
  assert.equal(detectAmbiguityLocally("fine", "contact-a", suppression).isAmbiguous, true);
});
