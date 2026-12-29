import { useEffect, useMemo, useState } from "react";
import {
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { Stack } from "expo-router";
import * as SecureStore from "expo-secure-store";
import {
  ALLOWED_ACCESSORY_IDS,
  type AvatarAccessoryId,
  type AvatarCharacterId,
  type AvatarProfile,
  type AvatarRigState,
  DEFAULT_CHARACTERS,
  type RivePresetExpression,
  createDefaultAvatarProfile,
  resolveAvatarRenderState,
  validateAvatarProfile,
} from "@aura/avatar-engine";
import { AuraCharacterAvatar } from "../src/components/AuraCharacterAvatar";
import {
  type AvatarProfileStore,
  loadAvatarProfile,
  saveAvatarProfile,
} from "../src/features/avatar/avatar-profile";
import { colors, radii, spacing, typography } from "../src/theme/tokens";

const CHARACTER_ORDER: readonly AvatarCharacterId[] = ["luna", "kai", "milo", "nova"];

const PRESET_OPTIONS: ReadonlyArray<{ id: RivePresetExpression; label: string }> = [
  { id: "neutral", label: "Neutral" },
  { id: "smile", label: "Smile" },
  { id: "reassuring_nod", label: "Reassuring nod" },
  { id: "thinking", label: "Thinking" },
  { id: "sleepy", label: "Sleepy" },
];

const ACCESSORY_LABELS: Record<AvatarAccessoryId, string> = {
  none: "None",
  glasses: "Glasses",
  headphones: "Headphones",
  halo: "Halo",
  star_pin: "Star pin",
};

const PRESET_RIGS: Record<RivePresetExpression, AvatarRigState> = {
  neutral: { smile: 0.08, browFurrow: 0, blink: 0, mouthOpen: 0 },
  smile: { smile: 0.85, browFurrow: 0, blink: 0.05, mouthOpen: 0.12 },
  reassuring_nod: { smile: 0.55, browFurrow: 0, blink: 0.25, mouthOpen: 0 },
  thinking: { smile: 0, browFurrow: 0.72, blink: 0.1, mouthOpen: 0 },
  sleepy: { smile: 0.05, browFurrow: 0, blink: 0.82, mouthOpen: 0.08 },
};

const memoryFallback = new Map<string, string>();

function createAvatarProfileStore(): AvatarProfileStore {
  if (Platform.OS === "web") {
    return {
      getItem(key) {
        try {
          return globalThis.localStorage?.getItem(key) ?? memoryFallback.get(key) ?? null;
        } catch {
          return memoryFallback.get(key) ?? null;
        }
      },
      setItem(key, value) {
        memoryFallback.set(key, value);
        try {
          globalThis.localStorage?.setItem(key, value);
        } catch {
          // Keep in-memory fallback when localStorage is unavailable.
        }
      },
      removeItem(key) {
        memoryFallback.delete(key);
        try {
          globalThis.localStorage?.removeItem(key);
        } catch {
          // Ignore storage errors in restricted contexts.
        }
      },
    };
  }

  return {
    getItem(key) {
      return SecureStore.getItemAsync(key);
    },
    setItem(key, value) {
      return SecureStore.setItemAsync(key, value);
    },
    removeItem(key) {
      return SecureStore.deleteItemAsync(key);
    },
  };
}

export default function AvatarStudioScreen() {
  const store = useMemo(() => createAvatarProfileStore(), []);
  const [profile, setProfile] = useState<AvatarProfile>(() => createDefaultAvatarProfile("luna"));
  const [savedProfile, setSavedProfile] = useState<AvatarProfile>(() =>
    createDefaultAvatarProfile("luna")
  );
  const [preset, setPreset] = useState<RivePresetExpression>("neutral");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const loaded = await loadAvatarProfile(store);
        if (!active) return;
        setProfile(loaded);
        setSavedProfile(loaded);
      } catch {
        if (!active) return;
        const fallback = createDefaultAvatarProfile("luna");
        setProfile(fallback);
        setSavedProfile(fallback);
        setErrorMessage("Could not load saved avatar preferences. Showing default Luna profile.");
      } finally {
        if (active) setIsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [store]);

  const renderState = useMemo(
    () => resolveAvatarRenderState(profile, PRESET_RIGS[preset], preset),
    [profile, preset]
  );

  const hasUnsavedChanges = useMemo(
    () => JSON.stringify(profile) !== JSON.stringify(savedProfile),
    [profile, savedProfile]
  );

  function selectCharacter(characterId: AvatarCharacterId) {
    const base = DEFAULT_CHARACTERS[characterId];
    setErrorMessage("");
    setStatusMessage("");
    setProfile((prev) => ({
      ...prev,
      characterId: base.characterId,
      primaryColor: base.primaryColor,
      accentColor: base.accentColor,
    }));
  }

  function selectAccessory(accessoryId: AvatarAccessoryId) {
    setErrorMessage("");
    setStatusMessage("");
    setProfile((prev) => ({
      ...prev,
      accessoryId,
      hasGlasses: accessoryId === "glasses",
    }));
  }

  function toggleReducedMotion(enabled: boolean) {
    setErrorMessage("");
    setStatusMessage("");
    setProfile((prev) => ({
      ...prev,
      reducedMotion: enabled,
    }));
  }

  async function handleSave() {
    setIsSaving(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const validated = validateAvatarProfile(profile);
      const persisted = await saveAvatarProfile(store, validated);
      setProfile(persisted);
      setSavedProfile(persisted);
      setStatusMessage("Avatar profile saved locally.");
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to save avatar profile."
      );
    } finally {
      setIsSaving(false);
    }
  }

  async function handleReset() {
    setIsSaving(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const defaults = validateAvatarProfile(createDefaultAvatarProfile("luna"));
      const persisted = await saveAvatarProfile(store, defaults);
      setProfile(persisted);
      setSavedProfile(persisted);
      setPreset("neutral");
      setStatusMessage("Avatar profile reset to default Luna.");
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to reset avatar profile."
      );
    } finally {
      setIsSaving(false);
    }
  }

  const activeCharacter = DEFAULT_CHARACTERS[profile.characterId];
  const activePresetLabel =
    PRESET_OPTIONS.find((item) => item.id === preset)?.label ?? preset;

  return (
    <SafeAreaView style={styles.root}>
      <Stack.Screen
        options={{
          title: "Avatar Studio",
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.text,
        }}
      />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.title}>Avatar Studio</Text>
          <Text style={styles.subtitle}>
            Customize your local companion avatar. Preview expressions manually with no camera required.
          </Text>
        </View>

        {/* Live Preview Card */}
        <View
          style={styles.previewCard}
          accessibilityLabel={`Avatar preview: ${activeCharacter.name}, ${ACCESSORY_LABELS[profile.accessoryId]} accessory, ${activePresetLabel} expression${profile.reducedMotion ? ", reduced motion enabled" : ""}`}
        >
          <AuraCharacterAvatar
            customization={renderState.profile}
            rig={renderState.rig}
            size={112}
          />
          <Text style={styles.previewName}>{activeCharacter.name}</Text>
          <Text style={styles.previewMeta}>
            {activeCharacter.tagline} · Accessory: {ACCESSORY_LABELS[profile.accessoryId]} · Preset: {activePresetLabel}
          </Text>
          <Text style={styles.previewNote}>
            {renderState.animate
              ? "Dynamic expression preview active (local only)"
              : "Reduced motion active — static discrete preset preview"}
          </Text>
        </View>

        {/* Character Picker */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Character</Text>
          <View style={styles.characterGrid}>
            {CHARACTER_ORDER.map((id) => {
              const item = DEFAULT_CHARACTERS[id];
              const selected = profile.characterId === id;
              return (
                <Pressable
                  key={id}
                  onPress={() => selectCharacter(id)}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.name}, ${item.tagline}`}
                  accessibilityState={{ selected }}
                  style={[
                    styles.characterCard,
                    selected && styles.selectedCard,
                  ]}
                >
                  <View
                    style={[
                      styles.swatch,
                      {
                        backgroundColor: item.primaryColor,
                        borderColor: item.accentColor,
                      },
                    ]}
                  />
                  <Text style={styles.optionTitle}>{item.name}</Text>
                  <Text style={styles.optionCaption}>{item.tagline}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Accessory Picker */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Accessory</Text>
          <View style={styles.chipRow}>
            {ALLOWED_ACCESSORY_IDS.map((accessoryId) => {
              const selected = profile.accessoryId === accessoryId;
              const label = ACCESSORY_LABELS[accessoryId];
              return (
                <Pressable
                  key={accessoryId}
                  onPress={() => selectAccessory(accessoryId)}
                  accessibilityRole="button"
                  accessibilityLabel={`Accessory ${label}`}
                  accessibilityState={{ selected }}
                  style={[styles.chip, selected && styles.chipSelected]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      selected && styles.chipTextSelected,
                    ]}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Preset Expression Preview */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Expression Preview</Text>
          <Text style={styles.sectionDescription}>
            Local preview only — works everywhere without camera access or facial capture.
          </Text>
          <View style={styles.chipRow}>
            {PRESET_OPTIONS.map((option) => {
              const selected = preset === option.id;
              return (
                <Pressable
                  key={option.id}
                  onPress={() => {
                    setPreset(option.id);
                    setErrorMessage("");
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Preview ${option.label} expression`}
                  accessibilityState={{ selected }}
                  style={[styles.chip, selected && styles.chipSelected]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      selected && styles.chipTextSelected,
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Reduced Motion Toggle */}
        <View style={styles.toggleCard}>
          <View style={styles.toggleTextCol}>
            <Text style={styles.optionTitle}>Reduced motion</Text>
            <Text style={styles.sectionDescription}>
              Zeros dynamic rig offsets and disables continuous animation so the avatar snaps cleanly to discrete preset expressions.
            </Text>
          </View>
          <Switch
            value={profile.reducedMotion}
            onValueChange={toggleReducedMotion}
            accessibilityRole="switch"
            accessibilityLabel="Reduced motion"
            accessibilityState={{ checked: profile.reducedMotion }}
            trackColor={{ false: colors.border, true: colors.accentLavender }}
            thumbColor={profile.reducedMotion ? colors.background : colors.text}
          />
        </View>

        {/* Feedback */}
        {errorMessage ? (
          <View style={styles.errorBanner} accessibilityLiveRegion="polite">
            <Text style={styles.errorText}>{errorMessage}</Text>
          </View>
        ) : null}

        {statusMessage ? (
          <View style={styles.statusBanner} accessibilityLiveRegion="polite">
            <Text style={styles.statusText}>{statusMessage}</Text>
          </View>
        ) : null}

        {/* Save / Reset Actions */}
        <View style={styles.actionsRow}>
          <Pressable
            onPress={() => void handleReset()}
            disabled={isSaving || isLoading}
            accessibilityRole="button"
            accessibilityLabel="Reset avatar profile to default"
            accessibilityState={{ disabled: isSaving || isLoading, busy: isSaving }}
            style={[
              styles.secondaryBtn,
              (isSaving || isLoading) && styles.btnDisabled,
            ]}
          >
            <Text style={styles.secondaryBtnText}>Reset</Text>
          </Pressable>

          <Pressable
            onPress={() => void handleSave()}
            disabled={isSaving || isLoading}
            accessibilityRole="button"
            accessibilityLabel="Save avatar profile"
            accessibilityState={{ disabled: isSaving || isLoading, busy: isSaving }}
            style={[
              styles.primaryBtn,
              (isSaving || isLoading) && styles.btnDisabled,
            ]}
          >
            <Text style={styles.primaryBtnText}>
              {isSaving ? "Saving..." : hasUnsavedChanges ? "Save Changes" : "Saved"}
            </Text>
          </Pressable>
        </View>

        <Text style={styles.privacyFooter}>
          Saved locally as character, accessory, color, and motion preferences only — zero camera, landmark, or network data.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.lg,
    gap: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  header: {
    gap: spacing.xs,
  },
  title: {
    color: colors.text,
    ...typography.title,
  },
  subtitle: {
    color: colors.textMuted,
    ...typography.body,
  },
  previewCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    gap: spacing.sm,
  },
  previewName: {
    color: colors.text,
    ...typography.heading,
    marginTop: spacing.xs,
  },
  previewMeta: {
    color: colors.accentLavender,
    ...typography.caption,
    textAlign: "center",
  },
  previewNote: {
    color: colors.textMuted,
    ...typography.caption,
    textAlign: "center",
  },
  section: {
    gap: spacing.sm,
  },
  sectionTitle: {
    color: colors.text,
    ...typography.heading,
  },
  sectionDescription: {
    color: colors.textMuted,
    ...typography.caption,
  },
  characterGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  characterCard: {
    width: "48%",
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.xs,
  },
  selectedCard: {
    borderColor: colors.accentLavender,
    backgroundColor: colors.surfaceElevated,
  },
  swatch: {
    width: 28,
    height: 28,
    borderRadius: radii.pill,
    borderWidth: 2,
    marginBottom: spacing.xs,
  },
  optionTitle: {
    color: colors.text,
    ...typography.button,
  },
  optionCaption: {
    color: colors.textMuted,
    ...typography.caption,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  chip: {
    backgroundColor: colors.surface,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  chipSelected: {
    backgroundColor: colors.accentLavender,
    borderColor: colors.accentLavender,
  },
  chipText: {
    color: colors.text,
    ...typography.caption,
  },
  chipTextSelected: {
    color: colors.textOnAccent,
    fontWeight: "600",
  },
  toggleCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  toggleTextCol: {
    flex: 1,
    gap: spacing.xs,
  },
  errorBanner: {
    backgroundColor: colors.dangerBg,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.danger,
    padding: spacing.md,
  },
  errorText: {
    color: colors.danger,
    ...typography.caption,
  },
  statusBanner: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.accent,
    padding: spacing.md,
  },
  statusText: {
    color: colors.accent,
    ...typography.caption,
  },
  actionsRow: {
    flexDirection: "row",
    gap: spacing.md,
  },
  primaryBtn: {
    flex: 2,
    backgroundColor: colors.accent,
    borderRadius: radii.md,
    paddingVertical: spacing.md,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: {
    color: colors.textOnAccent,
    ...typography.button,
  },
  secondaryBtn: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: spacing.md,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: {
    color: colors.text,
    ...typography.button,
  },
  btnDisabled: {
    opacity: 0.6,
  },
  privacyFooter: {
    color: colors.textMuted,
    ...typography.caption,
    textAlign: "center",
  },
});
