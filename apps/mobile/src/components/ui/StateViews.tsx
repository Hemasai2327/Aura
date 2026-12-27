import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  colors as defaultColors,
  radii,
  spacing,
  type ThemeColors,
  typography,
} from "../../theme/tokens";

export interface LoadingStateProps {
  message?: string;
  theme?: ThemeColors;
}

export function LoadingState({
  message = "Loading…",
  theme = defaultColors,
}: LoadingStateProps) {
  return (
    <View
      style={[styles.centeredContainer, { backgroundColor: theme.background }]}
      accessibilityRole="progressbar"
      accessibilityLabel={message}
      accessibilityLiveRegion="polite"
    >
      <ActivityIndicator size="large" color={theme.accent} />
      <Text style={[styles.bodyText, { color: theme.textMuted }]}>
        {message}
      </Text>
    </View>
  );
}

export interface EmptyStateProps {
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  theme?: ThemeColors;
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
  theme = defaultColors,
}: EmptyStateProps) {
  const a11yLabel = description ? `${title}. ${description}` : title;

  return (
    <View
      style={[
        styles.cardContainer,
        { backgroundColor: theme.surface, borderColor: theme.border },
      ]}
      accessibilityRole="text"
      accessibilityLabel={a11yLabel}
      accessibilityLiveRegion="polite"
    >
      <Text style={[styles.headingText, { color: theme.text }]}>{title}</Text>
      {description ? (
        <Text style={[styles.bodyText, { color: theme.textMuted }]}>
          {description}
        </Text>
      ) : null}
      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          style={[styles.button, { backgroundColor: theme.accent }]}
        >
          <Text style={[styles.buttonText, { color: theme.textOnAccent }]}>
            {actionLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export interface ErrorStateProps {
  title?: string;
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
  theme?: ThemeColors;
}

export function ErrorState({
  title = "Something went wrong",
  message,
  retryLabel = "Try again",
  onRetry,
  theme = defaultColors,
}: ErrorStateProps) {
  return (
    <View
      style={[
        styles.cardContainer,
        { backgroundColor: theme.dangerBg, borderColor: theme.danger },
      ]}
      accessibilityRole="alert"
      accessibilityLabel={`${title}. ${message}`}
      accessibilityLiveRegion="polite"
    >
      <Text style={[styles.headingText, { color: theme.danger }]}>{title}</Text>
      <Text style={[styles.bodyText, { color: theme.text }]}>{message}</Text>
      {onRetry ? (
        <Pressable
          onPress={onRetry}
          accessibilityRole="button"
          accessibilityLabel={retryLabel}
          style={[styles.button, { backgroundColor: theme.accentLavender }]}
        >
          <Text style={[styles.buttonText, { color: theme.textOnAccent }]}>
            {retryLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export interface OfflineBannerProps {
  message?: string;
  theme?: ThemeColors;
}

export function OfflineBanner({
  message = "You are offline. Changes will sync when you reconnect.",
  theme = defaultColors,
}: OfflineBannerProps) {
  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: theme.warningBg, borderColor: theme.warning },
      ]}
      accessibilityRole="alert"
      accessibilityLabel={message}
      accessibilityLiveRegion="polite"
    >
      <Text style={[styles.captionText, { color: theme.warning }]}>
        {message}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  centeredContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.xl,
    gap: spacing.md,
  },
  cardContainer: {
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.xl,
    borderRadius: radii.lg,
    borderWidth: 1,
    gap: spacing.sm,
  },
  banner: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  headingText: {
    fontSize: typography.heading.fontSize,
    lineHeight: typography.heading.lineHeight,
    fontWeight: typography.heading.fontWeight,
    textAlign: "center",
  },
  bodyText: {
    fontSize: typography.body.fontSize,
    lineHeight: typography.body.lineHeight,
    fontWeight: typography.body.fontWeight,
    textAlign: "center",
  },
  captionText: {
    fontSize: typography.caption.fontSize,
    lineHeight: typography.caption.lineHeight,
    fontWeight: typography.caption.fontWeight,
    textAlign: "center",
  },
  button: {
    marginTop: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
  },
  buttonText: {
    fontSize: typography.button.fontSize,
    lineHeight: typography.button.lineHeight,
    fontWeight: typography.button.fontWeight,
  },
});
