import type { IntentLabel } from "@aura/contracts";

export interface AmbiguitySuggestion {
  isAmbiguous: boolean;
  confidence: number;
  languageHint: "en" | "hinglish" | "tanglish" | "tenglish" | "mixed";
  suggestedIntents: IntentLabel[];
  reason: string;
  suppressedByUser: boolean;
  safetyHold: boolean;
}

export interface LocalSuppressionState {
  /** key format: `${contactId}::${normalizedPhrase}` -> dismissal count */
  dismissals: Record<string, number>;
}

const DISMISSAL_SUPPRESS_THRESHOLD = 3;
/** Precision-over-recall gate: stay silent unless ambiguity confidence is high. */
const MIN_SUGGESTION_CONFIDENCE = 0.80;

const CRISIS_GUARD_PATTERNS: RegExp[] = [
  /\b(kill myself|want to die|end my life|self[- ]harm|hurt myself)\b/i,
];

interface PatternRule {
  pattern: RegExp;
  languageHint: AmbiguitySuggestion["languageHint"];
  confidence: number;
  suggestedIntents: IntentLabel[];
  reason: string;
}

const AMBIGUITY_RULES: PatternRule[] = [
  {
    pattern: /^(k|ok|okay|kk|oky|alright|sure)\.?$/i,
    languageHint: "en",
    confidence: 0.91,
    suggestedIntents: ["agreeing", "calm", "busy"],
    reason: "Short agreement replies are often read as distant or rushed without context.",
  },
  {
    pattern: /^(fine|whatever|do what you want|as you wish|up to you|forget it|leave it)\.?$/i,
    languageHint: "en",
    confidence: 0.94,
    suggestedIntents: ["calm", "reassuring", "serious", "frustrated"],
    reason: "Open-ended short phrases frequently trigger uncertainty about tone.",
  },
  {
    pattern: /^(we need to talk|call me|busy|later|not now)\.?$/i,
    languageHint: "en",
    confidence: 0.89,
    suggestedIntents: ["busy", "reassuring", "serious"],
    reason: "Brief timing replies can feel alarming without a reassuring context label.",
  },
  {
    pattern: /^(hmm+|hmmm+|oh|huh|wow|nice)\.?$/i,
    languageHint: "en",
    confidence: 0.78,
    suggestedIntents: ["neutral", "joking", "supportive"],
    reason: "Minimal reactions carry very different meanings depending on mood.",
  },
  {
    pattern: /^(achha|accha|theek hai|thik hai|koi nahi|chal|haan|han|sahi hai)\.?$/i,
    languageHint: "hinglish",
    confidence: 0.88,
    suggestedIntents: ["agreeing", "calm", "busy", "reassuring"],
    reason: "Brief Hinglish acknowledgements can read warmly or curtly across contexts.",
  },
  {
    pattern: /^(sare|seri|ok di|ok da|paravalla|paathukalam|vidunga)\.?$/i,
    languageHint: "tanglish",
    confidence: 0.87,
    suggestedIntents: ["agreeing", "reassuring", "calm", "busy"],
    reason: "Short Tanglish confirmations often benefit from an explicit tone hint.",
  },
  {
    pattern: /^(parledu|avunu|chuddam|cheppu|em ledhu|em ledu)\.?$/i,
    languageHint: "tenglish",
    confidence: 0.86,
    suggestedIntents: ["agreeing", "reassuring", "calm", "neutral"],
    reason: "Brief Telugu/Tenglish replies can sound flat without a quick tone tag.",
  },
  {
    pattern: /^(vale|bueno|esta bien|sige|oo nga|ok lang)\.?$/i,
    languageHint: "mixed",
    confidence: 0.85,
    suggestedIntents: ["agreeing", "calm", "reassuring"],
    reason: "Short mixed-language acknowledgements often read ambiguously.",
  },
];

export function normalizeDraft(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

export function detectAmbiguityLocally(
  draft: string,
  contactId: string,
  suppression: LocalSuppressionState = { dismissals: {} }
): AmbiguitySuggestion {
  const normalized = normalizeDraft(draft);
  if (!normalized) {
    return {
      isAmbiguous: false,
      confidence: 0,
      languageHint: "en",
      suggestedIntents: [],
      reason: "",
      suppressedByUser: false,
      safetyHold: false,
    };
  }

  // Safety guard: never attach playful/rewriting suggestions to crisis text
  for (const crisisPattern of CRISIS_GUARD_PATTERNS) {
    if (crisisPattern.test(normalized)) {
      return {
        isAmbiguous: false,
        confidence: 0,
        languageHint: "en",
        suggestedIntents: [],
        reason: "",
        suppressedByUser: false,
        safetyHold: true,
      };
    }
  }

  const key = `${contactId}::${normalized}`;
  const dismissalCount = suppression.dismissals[key] ?? 0;

  for (const rule of AMBIGUITY_RULES) {
    if (rule.pattern.test(normalized) && rule.confidence >= MIN_SUGGESTION_CONFIDENCE) {
      const suppressed = dismissalCount >= DISMISSAL_SUPPRESS_THRESHOLD;
      return {
        isAmbiguous: !suppressed,
        confidence: rule.confidence,
        languageHint: rule.languageHint,
        suggestedIntents: suppressed ? [] : rule.suggestedIntents,
        reason: suppressed ? "Suppressed locally based on your preferences for this contact." : rule.reason,
        suppressedByUser: suppressed,
        safetyHold: false,
      };
    }
  }

  return {
    isAmbiguous: false,
    confidence: 0.1,
    languageHint: "en",
    suggestedIntents: [],
    reason: "",
    suppressedByUser: false,
    safetyHold: false,
  };
}

export function recordLocalDismissal(
  suppression: LocalSuppressionState,
  contactId: string,
  draft: string
): LocalSuppressionState {
  const key = `${contactId}::${normalizeDraft(draft)}`;
  return {
    dismissals: {
      ...suppression.dismissals,
      [key]: (suppression.dismissals[key] ?? 0) + 1,
    },
  };
}
