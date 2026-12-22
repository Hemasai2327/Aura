import { StyleSheet, View } from "react-native";
import type { AvatarCustomization, AvatarRigState } from "@aura/avatar-engine";

export interface AuraCharacterAvatarProps {
  customization: AvatarCustomization;
  rig: AvatarRigState;
  size?: number;
}

/**
 * Real-time animated Bitmoji-style character driven by on-device facial blendshapes.
 * Works across Web, iOS, and Android with zero biometric persistence.
 */
export function AuraCharacterAvatar({
  customization,
  rig,
  size = 76,
}: AuraCharacterAvatarProps) {
  const eyeHeight = Math.max(2, (1 - rig.blink * 0.85) * (size * 0.14));
  const browTiltDeg = rig.browFurrow * 16;
  const mouthWidth = size * (0.28 + rig.smile * 0.16);
  const mouthHeight = Math.max(4, size * (0.06 + rig.mouthOpen * 0.16 + rig.smile * 0.04));
  const mouthRadius = rig.smile > 0.25 ? mouthHeight : 4;

  return (
    <View
      style={[
        styles.auraRing,
        {
          width: size + 10,
          height: size + 10,
          borderRadius: (size + 10) / 2,
          borderColor: customization.accentColor,
          backgroundColor: `${customization.primaryColor}33`,
        },
      ]}
    >
      <View
        style={[
          styles.head,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: customization.primaryColor,
          },
        ]}
      >
        {/* Hair / Crest */}
        <View
          style={[
            styles.crest,
            {
              width: size * 0.72,
              height: size * 0.22,
              borderRadius: size * 0.14,
              backgroundColor: customization.accentColor,
              top: -size * 0.04,
            },
          ]}
        />

        {/* Eyebrows */}
        <View style={[styles.row, { gap: size * 0.18, marginTop: size * 0.14 }]}>
          <View
            style={[
              styles.brow,
              {
                width: size * 0.18,
                backgroundColor: "#141024",
                transform: [{ rotate: `${browTiltDeg}deg` }],
              },
            ]}
          />
          <View
            style={[
              styles.brow,
              {
                width: size * 0.18,
                backgroundColor: "#141024",
                transform: [{ rotate: `${-browTiltDeg}deg` }],
              },
            ]}
          />
        </View>

        {/* Eyes */}
        <View style={[styles.row, { gap: size * 0.2, marginTop: size * 0.05 }]}>
          <View style={[styles.eye, { width: size * 0.14, height: eyeHeight }]} />
          <View style={[styles.eye, { width: size * 0.14, height: eyeHeight }]} />
        </View>

        {/* Optional Glasses */}
        {customization.hasGlasses ? (
          <View style={[styles.glassesRow, { top: size * 0.34 }]}>
            <View
              style={[
                styles.lens,
                { width: size * 0.26, height: size * 0.2, borderColor: customization.accentColor },
              ]}
            />
            <View style={[styles.bridge, { backgroundColor: customization.accentColor }]} />
            <View
              style={[
                styles.lens,
                { width: size * 0.26, height: size * 0.2, borderColor: customization.accentColor },
              ]}
            />
          </View>
        ) : null}

        {/* Animated Mouth */}
        <View
          style={[
            styles.mouth,
            {
              width: mouthWidth,
              height: mouthHeight,
              borderBottomLeftRadius: mouthRadius,
              borderBottomRightRadius: mouthRadius,
              borderTopLeftRadius: rig.smile > 0.25 ? 3 : mouthRadius,
              borderTopRightRadius: rig.smile > 0.25 ? 3 : mouthRadius,
              marginTop: size * 0.12,
              backgroundColor: "#141024",
            },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  auraRing: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
  },
  head: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    position: "relative",
  },
  crest: {
    position: "absolute",
    opacity: 0.9,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
  },
  brow: {
    height: 3,
    borderRadius: 2,
  },
  eye: {
    backgroundColor: "#FFFFFF",
    borderRadius: 99,
  },
  glassesRow: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
  },
  lens: {
    borderWidth: 2,
    borderRadius: 6,
    backgroundColor: "rgba(20, 16, 36, 0.18)",
  },
  bridge: {
    width: 6,
    height: 2,
  },
  mouth: {},
});

