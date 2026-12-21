export type ExpressionQualityTier = "high" | "medium" | "manual_only";

export type RivePresetExpression = "neutral" | "smile" | "reassuring_nod" | "thinking" | "sleepy";

export const EXPRESSION_UI_LABEL = "Live expression mirror" as const;
export const LOW_LIGHT_STATUS = "Low light — camera paused" as const;
export const MIN_LANDMARK_CONFIDENCE = 0.55;

export interface TierConfig {
  tier: ExpressionQualityTier;
  targetFps: number;
  useCamera: boolean;
  blendshapeCount: 52 | 0;
}

/**
 * Adaptive quality tiering based on onboarding benchmark FPS & thermal state.
 * Camera is always optional (10% of the flow); manual Rive 2D presets work everywhere.
 */
export function selectAdaptiveQualityTier(
  benchmarkedFps: number,
  thermalThrottled: boolean,
  cameraOptIn: boolean
): TierConfig {
  if (!cameraOptIn || thermalThrottled || benchmarkedFps < 12) {
    return { tier: "manual_only", targetFps: 0, useCamera: false, blendshapeCount: 0 };
  }
  if (benchmarkedFps >= 24) {
    return { tier: "high", targetFps: 30, useCamera: true, blendshapeCount: 52 };
  }
  return { tier: "medium", targetFps: 15, useCamera: true, blendshapeCount: 52 };
}

/**
 * Lightweight 1D One-Euro filter for smoothing jittery facial blendshapes locally in RAM.
 */
export class OneEuroFilter {
  private prevValue: number | null = null;
  private prevDerivative = 0;

  constructor(
    private readonly minCutoff = 1.0,
    private readonly beta = 0.05,
    private readonly dCutoff = 1.0
  ) {}

  reset(): void {
    this.prevValue = null;
    this.prevDerivative = 0;
  }

  filter(value: number, dtSeconds: number): number {
    if (this.prevValue === null || dtSeconds <= 0) {
      this.prevValue = value;
      return value;
    }

    const alphaD = this.alpha(dtSeconds, this.dCutoff);
    const derivative = (value - this.prevValue) / dtSeconds;
    const smoothedDerivative = alphaD * derivative + (1 - alphaD) * this.prevDerivative;
    this.prevDerivative = smoothedDerivative;

    const cutoff = this.minCutoff + this.beta * Math.abs(smoothedDerivative);
    const alphaV = this.alpha(dtSeconds, cutoff);
    const next = alphaV * value + (1 - alphaV) * this.prevValue;
    this.prevValue = next;
    return next;
  }

  private alpha(dt: number, cutoff: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
}

export interface FrameEvaluation {
  active: boolean;
  statusMessage: string;
  presetFallback: RivePresetExpression;
  smoothedBlendshapes: Record<string, number>;
}

export interface MappedExpression {
  preset: RivePresetExpression;
  suggestedIntent: "agreeing" | "calm" | "busy" | "reassuring";
  suggestedMood: "Available to chat" | "A little busy" | "Need quiet space" | "Feeling calm";
}

/**
 * Maps smoothed MediaPipe facial movement blendshapes to an avatar preset and
 * optional intent/mood suggestion (movement-based, never a psychological diagnosis).
 */
export function mapBlendshapesToExpression(
  smoothed: Record<string, number>
): MappedExpression {
  const smile = ((smoothed["mouthSmileLeft"] ?? 0) + (smoothed["mouthSmileRight"] ?? 0)) / 2;
  const browDown = ((smoothed["browDownLeft"] ?? 0) + (smoothed["browDownRight"] ?? 0)) / 2;
  const eyeBlink = ((smoothed["eyeBlinkLeft"] ?? 0) + (smoothed["eyeBlinkRight"] ?? 0)) / 2;

  if (smile > 0.32) {
    return { preset: "smile", suggestedIntent: "agreeing", suggestedMood: "Available to chat" };
  }
  if (browDown > 0.32) {
    return { preset: "thinking", suggestedIntent: "busy", suggestedMood: "A little busy" };
  }
  if (eyeBlink > 0.45) {
    return { preset: "sleepy", suggestedIntent: "calm", suggestedMood: "Need quiet space" };
  }
  return { preset: "neutral", suggestedIntent: "calm", suggestedMood: "Feeling calm" };
}

/**
 * Ephemeral in-RAM expression processor. Never caches or uploads raw landmarks/blendshapes.
 */
export class EphemeralExpressionSession {
  private cameraActive = false;
  private readonly filters = new Map<string, OneEuroFilter>();

  startCamera(tier: TierConfig): boolean {
    this.cameraActive = tier.useCamera;
    return this.cameraActive;
  }

  /** Hard OS-level background kill-switch: immediately zeroes ephemeral state. */
  killCameraOnBackground(): void {
    this.cameraActive = false;
    this.filters.clear();
  }

  processFrame(
    confidence: number,
    rawBlendshapes: Record<string, number>,
    dtSeconds: number
  ): FrameEvaluation {
    if (!this.cameraActive || confidence < MIN_LANDMARK_CONFIDENCE) {
      return {
        active: false,
        statusMessage: this.cameraActive ? LOW_LIGHT_STATUS : "Manual preset mode",
        presetFallback: "neutral",
        smoothedBlendshapes: {},
      };
    }

    const smoothedBlendshapes: Record<string, number> = {};
    for (const [key, val] of Object.entries(rawBlendshapes)) {
      let f = this.filters.get(key);
      if (!f) {
        f = new OneEuroFilter();
        this.filters.set(key, f);
      }
      smoothedBlendshapes[key] = Math.max(0, Math.min(1, f.filter(val, dtSeconds)));
    }

    return {
      active: true,
      statusMessage: EXPRESSION_UI_LABEL,
      presetFallback: "neutral",
      smoothedBlendshapes,
    };
  }
}

