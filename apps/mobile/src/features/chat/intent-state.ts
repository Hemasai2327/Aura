import type { IntentLabel } from "@aura/contracts";
import {
  normalizeDraft,
  recordLocalDismissal,
  type LocalSuppressionState,
} from "@aura/emotion-context";

export const DISMISSAL_SUPPRESS_THRESHOLD = 3;

export type IntentConfirmationSource = "manual" | "suggestion_accepted";

export interface DraftIntent {
  suggested?: IntentLabel;
  confirmed?: IntentLabel;
  source?: IntentConfirmationSource;
  suggestedForDraft?: string;
}

export interface DismissSuggestionResult {
  state: DraftIntent;
  suppressionState: LocalSuppressionState;
  suppressed: boolean;
}

export interface IntentDraftPayload {
  text: string;
  intent?: IntentLabel;
}

export function createDraftIntent(): DraftIntent {
  return {};
}

export function setSuggestedIntent(
  state: DraftIntent,
  label: IntentLabel | undefined,
  draftText: string,
  safetyHold = false
): DraftIntent {
  const normalized = normalizeDraft(draftText);

  if (safetyHold) {
    if (state.source === "manual" && state.confirmed) {
      return {
        confirmed: state.confirmed,
        source: "manual",
      };
    }
    return {};
  }

  if (!label || !normalized) {
    if (state.confirmed) {
      return {
        confirmed: state.confirmed,
        source: state.source,
        ...(state.source === "suggestion_accepted" && state.suggestedForDraft
          ? { suggestedForDraft: state.suggestedForDraft }
          : {}),
      };
    }
    return {};
  }

  return {
    ...state,
    suggested: label,
    suggestedForDraft: normalized,
  };
}

export function confirmIntent(
  state: DraftIntent,
  label: IntentLabel,
  source: IntentConfirmationSource
): DraftIntent {
  if (source === "manual") {
    return {
      confirmed: label,
      source: "manual",
    };
  }

  return {
    confirmed: label,
    source: "suggestion_accepted",
    ...(state.suggestedForDraft ? { suggestedForDraft: state.suggestedForDraft } : {}),
  };
}

export function dismissSuggestion(
  state: DraftIntent,
  contactId: string,
  draftText: string,
  suppressionState: LocalSuppressionState
): DismissSuggestionResult {
  const nextSuppression = recordLocalDismissal(suppressionState, contactId, draftText);
  const key = `${contactId}::${normalizeDraft(draftText)}`;
  const count = nextSuppression.dismissals[key] ?? 0;

  const nextState: DraftIntent =
    state.confirmed && state.source
      ? {
          confirmed: state.confirmed,
          source: state.source,
          ...(state.source === "suggestion_accepted" && state.suggestedForDraft
            ? { suggestedForDraft: state.suggestedForDraft }
            : {}),
        }
      : {};

  return {
    state: nextState,
    suppressionState: nextSuppression,
    suppressed: count >= DISMISSAL_SUPPRESS_THRESHOLD,
  };
}

export function clearIntent(_state: DraftIntent): DraftIntent {
  return {};
}

export function updateDraftText(state: DraftIntent, nextText: string): DraftIntent {
  const normalizedNext = normalizeDraft(nextText);

  if (state.source === "manual" && state.confirmed) {
    if (state.suggested !== undefined && state.suggestedForDraft !== normalizedNext) {
      return {
        confirmed: state.confirmed,
        source: "manual",
      };
    }
    return state;
  }

  if (state.source === "suggestion_accepted" && state.confirmed) {
    if (!normalizedNext || (state.suggestedForDraft !== undefined && state.suggestedForDraft !== normalizedNext)) {
      return {};
    }
    return state;
  }

  if (state.suggested !== undefined && state.suggestedForDraft !== normalizedNext) {
    return {};
  }

  return state;
}

export function buildPayload(draftText: string, intentState: DraftIntent): IntentDraftPayload {
  const payload: IntentDraftPayload = { text: draftText };
  if (intentState.confirmed) {
    payload.intent = intentState.confirmed;
  }
  return payload;
}
