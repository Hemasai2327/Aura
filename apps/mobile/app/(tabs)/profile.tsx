import { useCallback, useEffect, useState } from "react";
import { router } from "expo-router";
import {
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import type { ReportAbuseDTO } from "@aura/contracts";
import { AuraApiClient } from "../../src/api/client";
import { ErrorState, OfflineBanner } from "../../src/components/ui/StateViews";
import { getClientConfig } from "../../src/config/env";
import { executeAccountDeletion } from "../../src/features/privacy/delete-account";
import { clearAccountData } from "../../src/storage/localDb";
import {
  clearSession,
  getPrivacyPref,
  getSessionTokens,
  getStoredSession,
  setPrivacyPref,
} from "../../src/storage/securePrefs";
import { colors, radii, spacing, typography } from "../../src/theme/tokens";

interface ActiveDevice {
  id: string;
  platform: string;
  identityKey: string;
  createdAt: string;
}

const REPORT_REASONS: Array<{
  key: ReportAbuseDTO["reason"];
  label: string;
}> = [
  { key: "harassment", label: "Harassment" },
  { key: "coercion", label: "Coercion" },
  { key: "impersonation", label: "Impersonation" },
  { key: "spam", label: "Spam" },
  { key: "other", label: "Other" },
];

export default function ProfileScreen() {
  const [hideLockContent, setHideLockContent] = useState(true);
  const [antiScreenshot, setAntiScreenshot] = useState(false);
  const [readReceiptsEnabled, setReadReceiptsEnabled] = useState(true);
  const [isDemoMode, setIsDemoMode] = useState(false);

  const [currentDeviceId, setCurrentDeviceId] = useState<string | null>(null);
  const [devices, setDevices] = useState<ActiveDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);

  const [signingOut, setSigningOut] = useState(false);
  const [signOutStatus, setSignOutStatus] = useState<string | null>(null);

  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteStatus, setDeleteStatus] = useState<string | null>(null);

  // Block / Unblock user state
  const [blockUserId, setBlockUserId] = useState("");
  const [blockAction, setBlockAction] = useState<"block" | "unblock" | null>(null);
  const [blockStatus, setBlockStatus] = useState<string | null>(null);
  const [blockError, setBlockError] = useState<string | null>(null);

  // Report abuse inline form state
  const [reportUserId, setReportUserId] = useState("");
  const [reportReason, setReportReason] = useState<ReportAbuseDTO["reason"]>("harassment");
  const [reportMessageId, setReportMessageId] = useState("");
  const [reportSignatureB64, setReportSignatureB64] = useState("");
  const [reportExcerpt, setReportExcerpt] = useState("");
  const [excerptPreviewConfirmed, setExcerptPreviewConfirmed] = useState(false);
  const [submittingReport, setSubmittingReport] = useState(false);
  const [reportStatus, setReportStatus] = useState<string | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);

  const loadDevices = useCallback(async () => {
    setDevicesError(null);
    let config;
    try {
      config = getClientConfig();
      setIsDemoMode(config.demo);
    } catch {
      setDevicesError("Could not load API configuration.");
      return;
    }

    if (config.demo) {
      setDevices([]);
      return;
    }

    setDevicesLoading(true);
    try {
      const [session, tokens] = await Promise.all([
        getStoredSession(),
        getSessionTokens(),
      ]);
      if (!session || !tokens?.accessToken) {
        setDevices([]);
        setCurrentDeviceId(null);
        return;
      }

      setCurrentDeviceId(session.deviceId);
      if (session.peerUserId) {
        setReportUserId((prev) => prev || session.peerUserId || "");
        setBlockUserId((prev) => prev || session.peerUserId || "");
      }

      const res = await fetch(
        `${config.apiBaseUrl}/auth/devices/${encodeURIComponent(session.userId)}`,
        {
          headers: {
            authorization: `Bearer ${tokens.accessToken}`,
          },
        }
      );
      if (!res.ok) {
        throw new Error(`AURA API ${res.status}: ${await res.text()}`);
      }
      const data = (await res.json()) as {
        userId: string;
        devices: ActiveDevice[];
      };
      setDevices(Array.isArray(data.devices) ? data.devices : []);
    } catch (err) {
      setDevicesError(
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : "Unable to load active devices."
      );
    } finally {
      setDevicesLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [hideLock, antiShot, shareReceipts] = await Promise.all([
          getPrivacyPref("hideLockContent"),
          getPrivacyPref("antiScreenshot"),
          getPrivacyPref("shareReadReceipts"),
        ]);
        setHideLockContent(hideLock);
        setAntiScreenshot(antiShot);
        setReadReceiptsEnabled(shareReceipts);
      } catch {
        // Fallback when SecureStore is unavailable in non-native preview
      }
    })();
    void loadDevices();
  }, [loadDevices]);

  function toggleHideLock(val: boolean) {
    setHideLockContent(val);
    void setPrivacyPref("hideLockContent", val).catch(() => {});
  }

  function toggleAntiScreenshot(val: boolean) {
    setAntiScreenshot(val);
    void setPrivacyPref("antiScreenshot", val).catch(() => {});
  }

  function toggleReadReceipts(val: boolean) {
    setReadReceiptsEnabled(val);
    void setPrivacyPref("shareReadReceipts", val).catch(() => {});
  }

  async function handleRevokeDevice(deviceId: string) {
    if (revokingDeviceId) return;
    setRevokingDeviceId(deviceId);
    setDevicesError(null);
    try {
      const config = getClientConfig();
      if (config.demo) {
        setDevicesError("Device revocation is unavailable in demo mode.");
        return;
      }
      const [session, tokens] = await Promise.all([
        getStoredSession(),
        getSessionTokens(),
      ]);
      if (!session || !tokens?.accessToken) {
        setDevicesError("You must be signed in online to revoke a device.");
        return;
      }

      const res = await fetch(
        `${config.apiBaseUrl}/devices/${encodeURIComponent(deviceId)}`,
        {
          method: "DELETE",
          headers: {
            authorization: `Bearer ${tokens.accessToken}`,
          },
        }
      );
      if (!res.ok) {
        throw new Error(`AURA API ${res.status}: ${await res.text()}`);
      }

      if (deviceId === session.deviceId) {
        await clearAccountData(session.userId);
        await clearSession(session.userId);
        router.replace("/onboarding");
        return;
      }

      await loadDevices();
    } catch (err) {
      setDevicesError(
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : "Failed to revoke device."
      );
    } finally {
      setRevokingDeviceId(null);
    }
  }

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutStatus(null);
    try {
      const [session, tokens] = await Promise.all([
        getStoredSession(),
        getSessionTokens(),
      ]);

      let config;
      try {
        config = getClientConfig();
      } catch {
        config = null;
      }

      if (config && !config.demo && tokens?.accessToken) {
        try {
          await fetch(`${config.apiBaseUrl}/auth/logout`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${tokens.accessToken}`,
            },
            body: JSON.stringify(
              tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}
            ),
          });
        } catch {
          // Always proceed with local session cleanup even if network logout fails.
        }
      }

      if (session?.userId) {
        await clearAccountData(session.userId).catch(() => {});
        await clearSession(session.userId).catch(() => {});
      } else {
        await clearSession().catch(() => {});
      }

      router.replace("/onboarding");
    } catch (err) {
      setSignOutStatus(
        err instanceof Error ? err.message : "Could not complete sign out."
      );
    } finally {
      setSigningOut(false);
    }
  }

  async function handleBlockAction(action: "block" | "unblock") {
    if (blockAction) return;
    setBlockError(null);
    setBlockStatus(null);

    const targetUserId = blockUserId.trim();
    if (!targetUserId) {
      setBlockError("Enter a user ID (UUID) to block or unblock.");
      return;
    }

    let config;
    try {
      config = getClientConfig();
    } catch (err) {
      setBlockError(
        err instanceof Error ? err.message : "Could not load API configuration."
      );
      return;
    }

    if (config.demo) {
      setBlockStatus(
        `Demo mode: ${action === "block" ? "block" : "unblock"} request was not sent to a live server.`
      );
      return;
    }

    setBlockAction(action);
    try {
      const [session, tokens] = await Promise.all([
        getStoredSession(),
        getSessionTokens(),
      ]);
      if (!session || !tokens?.accessToken) {
        setBlockError("You must be signed in online to manage blocked users.");
        return;
      }

      const api = new AuraApiClient(
        session.deviceId,
        tokens.accessToken,
        config.apiBaseUrl
      );
      if (action === "block") {
        await api.blockUser(targetUserId);
        setBlockStatus(`Blocked user ${targetUserId.slice(0, 8)}….`);
      } else {
        await api.unblockUser(targetUserId);
        setBlockStatus(`Unblocked user ${targetUserId.slice(0, 8)}….`);
      }
    } catch (err) {
      setBlockError(
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : `Failed to ${action} user.`
      );
    } finally {
      setBlockAction(null);
    }
  }

  async function handleSubmitReport() {
    if (submittingReport) return;
    setReportError(null);
    setReportStatus(null);

    const trimmedUserId = reportUserId.trim();
    if (!trimmedUserId) {
      setReportError("Enter the reported user ID (UUID) before submitting.");
      return;
    }

    const wantsExcerpt = reportExcerpt.trim().length > 0;
    if (wantsExcerpt && !excerptPreviewConfirmed) {
      setReportError(
        "Please confirm the excerpt preview checkbox before submitting an unverified report excerpt."
      );
      return;
    }

    let config;
    try {
      config = getClientConfig();
    } catch (err) {
      setReportError(
        err instanceof Error ? err.message : "Could not load API configuration."
      );
      return;
    }

    if (config.demo) {
      setReportStatus(
        "Demo mode: report not sent to a live server. Reports are always labeled unverified_user_report."
      );
      return;
    }

    setSubmittingReport(true);
    try {
      const [session, tokens] = await Promise.all([
        getStoredSession(),
        getSessionTokens(),
      ]);
      if (!session || !tokens?.accessToken) {
        setReportError("You must be signed in online to submit an abuse report.");
        return;
      }

      const payload: ReportAbuseDTO = {
        reportedUserId: trimmedUserId,
        reason: reportReason,
      };

      if (wantsExcerpt) {
        if (!reportMessageId.trim() || !reportSignatureB64.trim()) {
          setReportError(
            "Including an excerpt requires both Message ID (UUID) and Sender Signature (base64)."
          );
          return;
        }
        payload.messageFrankingProof = {
          messageId: reportMessageId.trim(),
          senderSignatureB64: reportSignatureB64.trim(),
          userApprovedExcerpt: reportExcerpt.trim(),
          timestamp: new Date().toISOString(),
        };
      }

      const api = new AuraApiClient(
        session.deviceId,
        tokens.accessToken,
        config.apiBaseUrl
      );
      const res = await api.reportAbuse(payload);
      setReportStatus(
        `Report received (ID: ${res.reportId.slice(0, 8)}…) • Status: unverified_user_report.`
      );
      setReportExcerpt("");
      setReportMessageId("");
      setReportSignatureB64("");
      setExcerptPreviewConfirmed(false);
    } catch (err) {
      setReportError(
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : "Failed to submit abuse report."
      );
    } finally {
      setSubmittingReport(false);
    }
  }

  async function handleDeletePress() {
    if (deleting) return;
    if (!deleteConfirm) {
      setDeleteStatus(null);
      setDeleteConfirm(true);
      return;
    }

    setDeleting(true);
    setDeleteStatus("Deleting account on server...");
    try {
      const [session, tokens] = await Promise.all([
        getStoredSession(),
        getSessionTokens(),
      ]);
      if (!session || !tokens?.accessToken) {
        setDeleteConfirm(false);
        setDeleteStatus(
          "You must be signed in online to delete your account. Local data was preserved."
        );
        return;
      }

      const config = getClientConfig();
      const api = new AuraApiClient(session.deviceId, tokens.accessToken, config.apiBaseUrl);
      const result = await executeAccountDeletion({
        deleteRemoteAccount: () => api.deleteAccount(),
        clearLocalAccountData: async () => {
          await clearAccountData(session.userId);
          await clearSession(session.userId);
        },
      });

      setDeleteConfirm(false);
      if (result.ok) {
        setDeleteStatus("Account deleted and local data cleared.");
      } else {
        setDeleteStatus(result.error);
      }
    } catch (err) {
      setDeleteConfirm(false);
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : "Account deletion failed. Local data was preserved.";
      setDeleteStatus(message);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        {isDemoMode ? (
          <OfflineBanner message="Demo mode: account actions and device sync are offline only." />
        ) : null}

        <View style={styles.card}>
          <Text style={styles.title}>Privacy & Safety</Text>
          <Text style={styles.row}>
            • Encryption: Alpha envelope adapter (not full Double Ratchet yet)
          </Text>
          <Text style={styles.row}>
            • Camera: Off by default, ephemeral RAM only when you preview
          </Text>
          <Text style={styles.row}>
            • Analytics: Minimal aggregate counts; zero plaintext or emotion logs
          </Text>
          <Text style={styles.row}>• Age Gate: 18+ adult pilot only</Text>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open Avatar Studio"
            style={styles.secondaryBtn}
            onPress={() => router.push("/avatar-studio")}
          >
            <Text style={styles.secondaryBtnText}>Open Avatar Studio</Text>
          </Pressable>

          <View style={styles.toggleRow}>
            <View style={styles.toggleText}>
              <Text style={styles.toggleLabel}>Hide content & intent on lock screen</Text>
              <Text style={styles.toggleHint}>
                On by default: push wakes are opaque and lock screens show a generic "New
                message" notification without message text or intent.
              </Text>
            </View>
            <Switch value={hideLockContent} onValueChange={toggleHideLock} />
          </View>

          <View style={styles.toggleRow}>
            <View style={styles.toggleText}>
              <Text style={styles.toggleLabel}>Screen-capture protection</Text>
              <Text style={styles.toggleHint}>
                Android: best-effort FLAG_SECURE may block screenshots and app-switcher
                previews. iOS: no universal screenshot prevention; relies on OS notification
                and privacy controls only. No app can prevent an external camera.
              </Text>
            </View>
            <Switch value={antiScreenshot} onValueChange={toggleAntiScreenshot} />
          </View>

          <View style={styles.toggleRow}>
            <View style={styles.toggleText}>
              <Text style={styles.toggleLabel}>Read receipts</Text>
              <Text style={styles.toggleHint}>
                On by default. When turned off, peer sharing of your read receipts is
                suppressed locally on this device.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Toggle read receipts"
              value={readReceiptsEnabled}
              onValueChange={toggleReadReceipts}
            />
          </View>
        </View>

        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Active Devices</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Refresh active devices"
              onPress={() => {
                void loadDevices();
              }}
              style={styles.inlineLinkBtn}
            >
              <Text style={styles.inlineLinkText}>
                {devicesLoading ? "Loading…" : "Refresh"}
              </Text>
            </Pressable>
          </View>

          {devicesError ? (
            <ErrorState
              title="Could not load devices"
              message={devicesError}
              retryLabel="Retry"
              onRetry={() => {
                void loadDevices();
              }}
            />
          ) : null}

          {!devicesLoading && devices.length === 0 && !devicesError ? (
            <Text style={styles.hint}>
              {isDemoMode
                ? "Device management is unavailable in offline demo mode."
                : "No active devices found (sign in online to manage devices)."}
            </Text>
          ) : null}

          {devices.map((device) => {
            const isCurrent = device.id === currentDeviceId;
            return (
              <View key={device.id} style={styles.deviceRow}>
                <View style={styles.deviceInfo}>
                  <Text style={styles.deviceTitle}>
                    {device.platform.toUpperCase()} {isCurrent ? "(This device)" : ""}
                  </Text>
                  <Text style={styles.deviceMeta}>
                    ID: {device.id.slice(0, 8)}… • Added{" "}
                    {new Date(device.createdAt).toLocaleDateString()}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Revoke device ${device.id}`}
                  disabled={revokingDeviceId === device.id}
                  onPress={() => {
                    void handleRevokeDevice(device.id);
                  }}
                  style={styles.revokeBtn}
                >
                  <Text style={styles.revokeBtnText}>
                    {revokingDeviceId === device.id ? "Revoking…" : "Revoke"}
                  </Text>
                </Pressable>
              </View>
            );
          })}
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Block / Unblock User</Text>
          <Text style={styles.hint}>
            Block a user ID to prevent new messages or invites, or unblock a previously
            blocked user.
          </Text>

          <Text style={styles.fieldLabel}>User ID (UUID)</Text>
          <TextInput
            accessibilityLabel="User ID to block or unblock"
            value={blockUserId}
            onChangeText={setBlockUserId}
            placeholder="00000000-0000-0000-0000-000000000000"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />

          <View style={styles.blockActionsRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Block user"
              disabled={blockAction !== null}
              onPress={() => {
                void handleBlockAction("block");
              }}
              style={[styles.revokeBtn, styles.blockActionBtn]}
            >
              <Text style={styles.revokeBtnText}>
                {blockAction === "block" ? "Blocking…" : "Block User"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Unblock user"
              disabled={blockAction !== null}
              onPress={() => {
                void handleBlockAction("unblock");
              }}
              style={[styles.secondaryBtn, styles.blockActionBtn]}
            >
              <Text style={styles.secondaryBtnText}>
                {blockAction === "unblock" ? "Unblocking…" : "Unblock User"}
              </Text>
            </Pressable>
          </View>

          {blockError ? (
            <ErrorState
              title="Block action failed"
              message={blockError}
              retryLabel="Dismiss"
              onRetry={() => setBlockError(null)}
            />
          ) : null}

          {blockStatus ? (
            <Text style={styles.statusText} accessibilityLiveRegion="polite">
              {blockStatus}
            </Text>
          ) : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Report Abuse</Text>
          <Text style={styles.hint}>
            Submitted reports are stored honestly as{" "}
            <Text style={styles.monoInline}>unverified_user_report</Text> until
            cryptographic message-franking verification is available.
          </Text>

          <Text style={styles.fieldLabel}>Reported user ID (UUID)</Text>
          <TextInput
            accessibilityLabel="Reported user ID"
            value={reportUserId}
            onChangeText={setReportUserId}
            placeholder="00000000-0000-0000-0000-000000000000"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />

          <Text style={styles.fieldLabel}>Reason</Text>
          <View style={styles.chipRow}>
            {REPORT_REASONS.map((r) => (
              <Pressable
                key={r.key}
                accessibilityRole="button"
                accessibilityState={{ selected: reportReason === r.key }}
                onPress={() => setReportReason(r.key)}
                style={[styles.chip, reportReason === r.key && styles.chipActive]}
              >
                <Text
                  style={[
                    styles.chipText,
                    reportReason === r.key && styles.chipTextActive,
                  ]}
                >
                  {r.label}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.fieldLabel}>Optional message excerpt (user-approved)</Text>
          <TextInput
            accessibilityLabel="Excerpt message ID"
            value={reportMessageId}
            onChangeText={setReportMessageId}
            placeholder="Message ID (UUID, required if attaching excerpt)"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />
          <TextInput
            accessibilityLabel="Excerpt sender signature"
            value={reportSignatureB64}
            onChangeText={setReportSignatureB64}
            placeholder="Sender signature (base64, required if attaching excerpt)"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />
          <TextInput
            accessibilityLabel="User-approved message excerpt"
            value={reportExcerpt}
            onChangeText={(val) => {
              setReportExcerpt(val);
              if (!val.trim()) setExcerptPreviewConfirmed(false);
            }}
            placeholder="Optional excerpt to include (max 2000 chars)"
            placeholderTextColor={colors.textMuted}
            multiline
            maxLength={2000}
            style={[styles.input, styles.textArea]}
          />

          {reportExcerpt.trim().length > 0 ? (
            <View style={styles.previewBox}>
              <Text style={styles.previewLabel}>
                Excerpt Preview (unverified_user_report):
              </Text>
              <Text style={styles.previewText}>{reportExcerpt.trim()}</Text>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: excerptPreviewConfirmed }}
                accessibilityLabel="Confirm excerpt preview before sending report"
                onPress={() => setExcerptPreviewConfirmed((prev) => !prev)}
                style={styles.checkboxRow}
              >
                <View
                  style={[
                    styles.checkboxBox,
                    excerptPreviewConfirmed && styles.checkboxBoxChecked,
                  ]}
                >
                  {excerptPreviewConfirmed ? (
                    <Text style={styles.checkboxMark}>✓</Text>
                  ) : null}
                </View>
                <Text style={styles.checkboxLabel}>
                  I have reviewed this excerpt preview and approve attaching it as an
                  unverified_user_report.
                </Text>
              </Pressable>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Submit abuse report"
            disabled={submittingReport}
            onPress={() => {
              void handleSubmitReport();
            }}
            style={styles.secondaryBtn}
          >
            <Text style={styles.secondaryBtnText}>
              {submittingReport ? "Submitting…" : "Submit Report"}
            </Text>
          </Pressable>

          {reportError ? (
            <ErrorState
              title="Report not submitted"
              message={reportError}
              retryLabel="Try again"
              onRetry={() => {
                void handleSubmitReport();
              }}
            />
          ) : null}

          {reportStatus ? (
            <Text style={styles.statusText} accessibilityLiveRegion="polite">
              {reportStatus}
            </Text>
          ) : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Account</Text>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Sign out"
            disabled={signingOut}
            style={styles.secondaryBtn}
            onPress={() => {
              void handleSignOut();
            }}
          >
            <Text style={styles.secondaryBtnText}>
              {signingOut ? "Signing Out…" : "Sign Out"}
            </Text>
          </Pressable>
          {signOutStatus ? <Text style={styles.statusText}>{signOutStatus}</Text> : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Delete account and data"
            disabled={deleting}
            style={[styles.deleteBtn, deleteConfirm && styles.deleteBtnConfirm]}
            onPress={() => {
              void handleDeletePress();
            }}
          >
            <Text style={styles.deleteText}>
              {deleting
                ? "Deleting Account..."
                : deleteConfirm
                  ? "Tap again to confirm permanent DELETE /v1/account"
                  : "Delete Account & Data"}
            </Text>
          </Pressable>
          {deleteStatus ? <Text style={styles.statusText}>{deleteStatus}</Text> : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollContent: {
    padding: spacing.lg,
    gap: spacing.lg,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.md,
  },
  title: {
    color: colors.text,
    fontSize: typography.title.fontSize,
    lineHeight: typography.title.lineHeight,
    fontWeight: typography.title.fontWeight,
    marginBottom: spacing.xs,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionTitle: {
    color: colors.text,
    fontSize: typography.heading.fontSize,
    lineHeight: typography.heading.lineHeight,
    fontWeight: typography.heading.fontWeight,
  },
  row: {
    color: colors.textMuted,
    fontSize: typography.body.fontSize,
    lineHeight: typography.body.lineHeight,
  },
  hint: {
    color: colors.textMuted,
    fontSize: typography.caption.fontSize,
    lineHeight: typography.caption.lineHeight,
  },
  monoInline: {
    color: colors.accentLavender,
    fontWeight: "600",
  },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingTop: spacing.sm,
  },
  toggleText: {
    flex: 1,
  },
  toggleLabel: {
    color: colors.text,
    fontSize: typography.body.fontSize,
    fontWeight: "600",
  },
  toggleHint: {
    color: colors.textMuted,
    fontSize: typography.caption.fontSize,
    lineHeight: typography.caption.lineHeight,
    marginTop: spacing.xs,
  },
  secondaryBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.lg,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: typography.button.fontSize,
    fontWeight: typography.button.fontWeight,
  },
  inlineLinkBtn: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  inlineLinkText: {
    color: colors.accentLavender,
    fontSize: typography.caption.fontSize,
    fontWeight: "600",
  },
  deviceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  deviceInfo: {
    flex: 1,
  },
  deviceTitle: {
    color: colors.text,
    fontSize: typography.body.fontSize,
    fontWeight: "600",
  },
  deviceMeta: {
    color: colors.textMuted,
    fontSize: typography.caption.fontSize,
    marginTop: 2,
  },
  revokeBtn: {
    backgroundColor: colors.dangerBg,
    borderColor: colors.danger,
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
  },
  revokeBtnText: {
    color: colors.danger,
    fontSize: typography.caption.fontSize,
    fontWeight: "600",
  },
  blockActionsRow: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  blockActionBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing.md,
    borderRadius: radii.lg,
  },
  fieldLabel: {
    color: colors.text,
    fontSize: typography.caption.fontSize,
    fontWeight: "600",
    marginTop: spacing.xs,
  },
  input: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    color: colors.text,
    fontSize: typography.caption.fontSize,
  },
  textArea: {
    minHeight: 72,
    textAlignVertical: "top",
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  chip: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipActive: {
    backgroundColor: colors.accentLavender,
    borderColor: colors.accentLavender,
  },
  chipText: {
    color: colors.text,
    fontSize: typography.caption.fontSize,
    fontWeight: "600",
  },
  chipTextActive: {
    color: colors.textOnAccent,
  },
  previewBox: {
    backgroundColor: colors.warningBg,
    borderColor: colors.warning,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  previewLabel: {
    color: colors.warning,
    fontSize: typography.caption.fontSize,
    fontWeight: "600",
  },
  previewText: {
    color: colors.text,
    fontSize: typography.caption.fontSize,
    lineHeight: typography.caption.lineHeight,
  },
  checkboxRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  checkboxBox: {
    width: 20,
    height: 20,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.warning,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
  checkboxBoxChecked: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  checkboxMark: {
    color: colors.textOnAccent,
    fontSize: 13,
    fontWeight: "700",
  },
  checkboxLabel: {
    color: colors.text,
    fontSize: typography.caption.fontSize,
    flex: 1,
    lineHeight: typography.caption.lineHeight,
  },
  deleteBtn: {
    marginTop: spacing.xs,
    backgroundColor: colors.dangerBg,
    borderColor: colors.danger,
    borderWidth: 1,
    borderRadius: radii.lg,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
  },
  deleteBtnConfirm: {
    backgroundColor: "#5C1E33",
  },
  deleteText: {
    color: colors.danger,
    fontSize: typography.button.fontSize,
    fontWeight: "700",
  },
  statusText: {
    color: colors.textMuted,
    fontSize: typography.caption.fontSize,
    lineHeight: typography.caption.lineHeight,
  },
});
