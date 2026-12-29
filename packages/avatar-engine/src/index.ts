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
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;

  constructor(minCutoff = 1.0, beta = 0.05, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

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

export type AvatarCharacterId = "luna" | "kai" | "milo" | "nova";

export type SituationContext = "casual" | "busy_work" | "late_night" | "playful";

export interface AvatarCustomization {
  characterId: AvatarCharacterId;
  primaryColor: string;
  accentColor: string;
  hasGlasses: boolean;
}

export const ALLOWED_ACCESSORY_IDS = [
  "none",
  "glasses",
  "headphones",
  "halo",
  "star_pin",
] as const;

export type AvatarAccessoryId = (typeof ALLOWED_ACCESSORY_IDS)[number];

export interface AvatarProfile {
  characterId: AvatarCharacterId;
  primaryColor: string;
  accentColor: string;
  hasGlasses: boolean;
  accessoryId: AvatarAccessoryId;
  reducedMotion: boolean;
}

export interface AvatarRenderState {
  profile: AvatarProfile;
  preset: RivePresetExpression;
  rig: AvatarRigState;
  animate: boolean;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ALLOWED_PROFILE_KEYS = new Set([
  "characterId",
  "primaryColor",
  "accentColor",
  "hasGlasses",
  "accessoryId",
  "reducedMotion",
]);
const ALLOWED_ACCESSORY_SET = new Set<string>(ALLOWED_ACCESSORY_IDS);

export const DEFAULT_CHARACTERS: Record<AvatarCharacterId, AvatarCustomization & { name: string; tagline: string }> = {
  luna: {
    characterId: "luna",
    name: "Luna",
    tagline: "Cosmic Violet",
    primaryColor: "#7353EB",
    accentColor: "#B9A6FF",
    hasGlasses: false,
  },
  kai: {
    characterId: "kai",
    name: "Kai",
    tagline: "Mint Spirit",
    primaryColor: "#2F8F6B",
    accentColor: "#8CF2BD",
    hasGlasses: true,
  },
  milo: {
    characterId: "milo",
    name: "Milo",
    tagline: "Warm Amber",
    primaryColor: "#D97736",
    accentColor: "#FCD34D",
    hasGlasses: false,
  },
  nova: {
    characterId: "nova",
    name: "Nova",
    tagline: "Neon Cyber",
    primaryColor: "#0EA5E9",
    accentColor: "#67E8F9",
    hasGlasses: true,
  },
};

function isValidHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR_RE.test(value);
}

/**
 * Returns the default customizable avatar profile for a known character.
 */
export function createDefaultAvatarProfile(
  characterId: AvatarCharacterId = "luna"
): AvatarProfile {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_CHARACTERS, characterId)) {
    throw new Error(`Invalid avatar characterId: ${String(characterId)}`);
  }
  const base = DEFAULT_CHARACTERS[characterId];
  return {
    characterId: base.characterId,
    primaryColor: base.primaryColor,
    accentColor: base.accentColor,
    hasGlasses: base.hasGlasses,
    accessoryId: base.hasGlasses ? "glasses" : "none",
    reducedMotion: false,
  };
}

/**
 * Strictly validates an untrusted avatar profile payload.
 * Rejects unknown keys, invalid character/accessory IDs, malformed hex colors, and non-booleans.
 */
export function validateAvatarProfile(input: unknown): AvatarProfile {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Invalid avatar profile: expected plain object");
  }

  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_PROFILE_KEYS.has(key)) {
      throw new Error(`Invalid avatar profile: unknown key "${key}"`);
    }
  }
  for (const requiredKey of ALLOWED_PROFILE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(record, requiredKey)) {
      throw new Error(`Invalid avatar profile: missing required key "${requiredKey}"`);
    }
  }

  const { characterId, primaryColor, accentColor, hasGlasses, accessoryId, reducedMotion } = record;

  if (
    typeof characterId !== "string" ||
    !Object.prototype.hasOwnProperty.call(DEFAULT_CHARACTERS, characterId)
  ) {
    throw new Error(`Invalid avatar profile: unsupported characterId "${String(characterId)}"`);
  }
  if (typeof accessoryId !== "string" || !ALLOWED_ACCESSORY_SET.has(accessoryId)) {
    throw new Error(`Invalid avatar profile: unsupported accessoryId "${String(accessoryId)}"`);
  }
  if (!isValidHexColor(primaryColor)) {
    throw new Error(`Invalid avatar profile: malformed primaryColor "${String(primaryColor)}"`);
  }
  if (!isValidHexColor(accentColor)) {
    throw new Error(`Invalid avatar profile: malformed accentColor "${String(accentColor)}"`);
  }
  if (typeof hasGlasses !== "boolean") {
    throw new Error("Invalid avatar profile: hasGlasses must be a boolean");
  }
  if (typeof reducedMotion !== "boolean") {
    throw new Error("Invalid avatar profile: reducedMotion must be a boolean");
  }

  return {
    characterId: characterId as AvatarCharacterId,
    primaryColor,
    accentColor,
    hasGlasses,
    accessoryId: accessoryId as AvatarAccessoryId,
    reducedMotion,
  };
}

/**
 * Resolves the final avatar render state for a frame.
 * When reducedMotion is true, dynamic rig offsets are zeroed and continuous animation is disabled
 * so the avatar snaps cleanly to the discrete preset expression.
 */
export function resolveAvatarRenderState(
  profile: AvatarProfile,
  rig: AvatarRigState,
  preset: RivePresetExpression
): AvatarRenderState {
  const validated = validateAvatarProfile(profile);
  if (validated.reducedMotion) {
    return {
      profile: validated,
      preset,
      rig: { smile: 0, browFurrow: 0, blink: 0, mouthOpen: 0 },
      animate: false,
    };
  }
  return {
    profile: validated,
    preset,
    rig: {
      smile: clamp01(rig.smile),
      browFurrow: clamp01(rig.browFurrow),
      blink: clamp01(rig.blink),
      mouthOpen: clamp01(rig.mouthOpen),
    },
    animate: true,
  };
}

export interface AvatarRigState {
  smile: number;
  browFurrow: number;
  blink: number;
  mouthOpen: number;
}

export interface PersonalBaseline {
  smileOffset: number;
  browOffset: number;
  blinkOffset: number;
}

export interface MappedExpression {
  preset: RivePresetExpression;
  suggestedIntent: "agreeing" | "calm" | "busy" | "reassuring" | "joking";
  suggestedMood: "Available to chat" | "A little busy" | "Need quiet space" | "Feeling calm";
  situation: SituationContext;
  rig: AvatarRigState;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * Maps smoothed MediaPipe facial movement blendshapes + situation context + personal baseline
 * to an animated character rig and optional intent/mood suggestion (movement-based, never a diagnosis).
 */
export function mapBlendshapesToExpression(
  smoothed: Record<string, number>,
  situation: SituationContext = "casual",
  baseline: PersonalBaseline = { smileOffset: 0, browOffset: 0, blinkOffset: 0 }
): MappedExpression {
  const rawSmile = ((smoothed["mouthSmileLeft"] ?? 0) + (smoothed["mouthSmileRight"] ?? 0)) / 2;
  const rawBrow = ((smoothed["browDownLeft"] ?? 0) + (smoothed["browDownRight"] ?? 0)) / 2;
  const rawBlink = ((smoothed["eyeBlinkLeft"] ?? 0) + (smoothed["eyeBlinkRight"] ?? 0)) / 2;
  const mouthOpen = clamp01(smoothed["jawOpen"] ?? 0);

  const smile = clamp01(rawSmile - baseline.smileOffset);
  const browFurrow = clamp01(rawBrow - baseline.browOffset);
  const blink = clamp01(rawBlink - baseline.blinkOffset);

  const rig: AvatarRigState = { smile, browFurrow, blink, mouthOpen };

  if (smile > 0.30) {
    return {
      preset: "smile",
      suggestedIntent: situation === "playful" ? "joking" : "agreeing",
      suggestedMood: "Available to chat",
      situation,
      rig,
    };
  }
  if (browFurrow > 0.28) {
    return {
      preset: "thinking",
      suggestedIntent: situation === "busy_work" ? "busy" : "reassuring",
      suggestedMood: situation === "late_night" ? "Need quiet space" : "A little busy",
      situation,
      rig,
    };
  }
  if (blink > 0.42) {
    return {
      preset: "sleepy",
      suggestedIntent: "calm",
      suggestedMood: situation === "late_night" ? "Need quiet space" : "Feeling calm",
      situation,
      rig,
    };
  }
  return {
    preset: "neutral",
    suggestedIntent: situation === "busy_work" ? "busy" : "calm",
    suggestedMood: situation === "busy_work" ? "A little busy" : "Feeling calm",
    situation,
    rig,
  };
}

export interface ExpressionFrame {
  timestampMs: number;
  confidence: number;
  blendshapes: Readonly<Record<string, number>>;
}

export type CaptureLifecycleState =
  | "idle"
  | "starting"
  | "active"
  | "paused"
  | "manual_only"
  | "error";

export interface StartCaptureOptions {
  benchmarkedFps: number;
  thermalThrottled?: boolean;
  cameraOptIn: boolean;
  permissionGranted: boolean;
}

export interface StartCaptureResult {
  started: boolean;
  state: CaptureLifecycleState;
  tier: TierConfig;
  reason?: string;
}

/**
 * Ephemeral in-RAM expression processor. Never caches or uploads raw landmarks/blendshapes.
 */
export class EphemeralExpressionSession {
  private cameraActive = false;
  private lifecycleState: CaptureLifecycleState = "idle";
  private captureGeneration = 0;
  private activeToken: number | null = null;
  private lastTimestampMs: number | null = null;
  private stopTracksCallback: (() => void) | null = null;
  private readonly filters = new Map<string, OneEuroFilter>();

  getState(): CaptureLifecycleState {
    return this.lifecycleState;
  }

  isCapturing(): boolean {
    return this.cameraActive;
  }

  startCamera(tier: TierConfig): boolean {
    if (!tier.useCamera) {
      this.stopCapture("manual_only");
      return false;
    }
    this.filters.clear();
    this.lastTimestampMs = null;
    this.cameraActive = true;
    this.lifecycleState = "active";
    return true;
  }

  /**
   * Explicit opt-in + permission + adaptive-tier gate before camera capture starts.
   * Refuses capture and enters manual_only when opted out, denied, thermally throttled, or low FPS.
   */
  startCapture(options: StartCaptureOptions): StartCaptureResult {
    const thermalThrottled = Boolean(options.thermalThrottled);
    if (!options.cameraOptIn) {
      const tier = selectAdaptiveQualityTier(options.benchmarkedFps, thermalThrottled, false);
      this.stopCapture("manual_only");
      return {
        started: false,
        state: "manual_only",
        tier,
        reason: "Camera opt-in disabled",
      };
    }
    if (!options.permissionGranted) {
      const tier = selectAdaptiveQualityTier(options.benchmarkedFps, thermalThrottled, false);
      this.stopCapture("manual_only");
      return {
        started: false,
        state: "manual_only",
        tier,
        reason: "Camera permission denied",
      };
    }

    const tier = selectAdaptiveQualityTier(options.benchmarkedFps, thermalThrottled, true);
    if (!tier.useCamera) {
      this.stopCapture("manual_only");
      return {
        started: false,
        state: "manual_only",
        tier,
        reason: thermalThrottled
          ? "Device thermally throttled"
          : "Device benchmark below minimum camera FPS",
      };
    }

    this.filters.clear();
    this.lastTimestampMs = null;
    this.cameraActive = true;
    this.lifecycleState = "active";
    return {
      started: true,
      state: "active",
      tier,
    };
  }

  /**
   * Allocates a generation token prior to async camera acquisition (e.g. getUserMedia).
   * Any later stopCapture/pauseCapture/killCameraOnBackground invalidates this token.
   */
  beginCaptureInit(): number {
    this.captureGeneration += 1;
    this.activeToken = this.captureGeneration;
    this.lifecycleState = "starting";
    return this.activeToken;
  }

  /**
   * Commits an async camera initialization only if its token is still current.
   * If cancelled/stopped in the meantime, immediately invokes stopTracks() and stays inactive.
   */
  completeCaptureInit(token: number, stopTracks: () => void): boolean {
    if (token !== this.captureGeneration || this.activeToken !== token) {
      stopTracks();
      return false;
    }
    if (this.stopTracksCallback) {
      const previousStop = this.stopTracksCallback;
      this.stopTracksCallback = null;
      previousStop();
    }
    this.stopTracksCallback = stopTracks;
    this.cameraActive = true;
    this.lifecycleState = "active";
    return true;
  }

  /** Pauses active capture, cancels pending init tokens, stops tracks, and clears ephemeral buffers. */
  pauseCapture(): void {
    this.stopCapture("paused");
  }

  /** Stops capture, invalidates pending init tokens, stops tracks, and zeroes all ephemeral buffers. */
  stopCapture(nextState: CaptureLifecycleState = "idle"): void {
    this.captureGeneration += 1;
    this.activeToken = null;
    this.cameraActive = false;
    this.lifecycleState = nextState;
    this.lastTimestampMs = null;
    this.filters.clear();
    if (this.stopTracksCallback) {
      const stopTracks = this.stopTracksCallback;
      this.stopTracksCallback = null;
      stopTracks();
    }
  }

  /** Hard OS-level background kill-switch: immediately zeroes ephemeral state and stops tracks. */
  killCameraOnBackground(): void {
    this.stopCapture("idle");
  }

  processExpressionFrame(frame: ExpressionFrame): FrameEvaluation {
    const dtSeconds =
      this.lastTimestampMs !== null && frame.timestampMs > this.lastTimestampMs
        ? (frame.timestampMs - this.lastTimestampMs) / 1000
        : 0;
    const evaluation = this.processFrame(frame.confidence, frame.blendshapes, dtSeconds);
    if (evaluation.active) {
      this.lastTimestampMs = frame.timestampMs;
    }
    return evaluation;
  }

  processFrame(
    confidence: number,
    rawBlendshapes: Readonly<Record<string, number>>,
    dtSeconds: number
  ): FrameEvaluation {
    if (!this.cameraActive) {
      return {
        active: false,
        statusMessage: "Manual preset mode",
        presetFallback: "neutral",
        smoothedBlendshapes: {},
      };
    }

    if (confidence < MIN_LANDMARK_CONFIDENCE) {
      // Face loss / low confidence: clear filter state so stale movement never leaks on recovery.
      this.filters.clear();
      this.lastTimestampMs = null;
      return {
        active: false,
        statusMessage: LOW_LIGHT_STATUS,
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

