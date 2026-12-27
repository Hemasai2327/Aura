import type { DeletionReceipt } from "@aura/contracts";

export interface DeleteAccountDependencies {
  deleteRemoteAccount: () => Promise<DeletionReceipt>;
  clearLocalAccountData: () => Promise<void>;
}

export type DeleteAccountResult =
  | { ok: true; receipt: DeletionReceipt }
  | { ok: false; error: string };

function isAcceptedDeletionReceipt(value: unknown): value is DeletionReceipt {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Partial<DeletionReceipt>;
  return (
    candidate.status === "deleted" &&
    typeof candidate.deletedAt === "string" &&
    candidate.deletedAt.length > 0 &&
    Array.isArray(candidate.retainedExceptions)
  );
}

/**
 * Deletes the account via the authenticated server endpoint (`DELETE /v1/account`)
 * and clears local account data/session ONLY after receiving an accepted
 * `{ status: "deleted", deletedAt, retainedExceptions }` receipt.
 */
export async function executeAccountDeletion(
  deps: DeleteAccountDependencies
): Promise<DeleteAccountResult> {
  let receipt: DeletionReceipt;
  try {
    receipt = await deps.deleteRemoteAccount();
  } catch (err) {
    const message =
      err instanceof Error && err.message.trim().length > 0
        ? err.message
        : "Account deletion failed. Please try again.";
    return { ok: false, error: message };
  }

  if (!isAcceptedDeletionReceipt(receipt)) {
    return {
      ok: false,
      error: "Server did not confirm account deletion. Local data was preserved.",
    };
  }

  await deps.clearLocalAccountData();
  return { ok: true, receipt };
}
