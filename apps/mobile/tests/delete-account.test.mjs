import assert from "node:assert/strict";
import { test } from "node:test";
import { executeAccountDeletion } from "../src/features/privacy/delete-account.ts";

test("executeAccountDeletion does NOT clear local data when API call fails", async () => {
  let cleared = false;
  const result = await executeAccountDeletion({
    deleteRemoteAccount: async () => {
      throw new Error("AURA API 503: service unavailable");
    },
    clearLocalAccountData: async () => {
      cleared = true;
    },
  });

  assert.equal(result.ok, false);
  assert.equal(cleared, false);
  assert.match(result.error, /503/);
});

test("executeAccountDeletion does NOT clear local data on unaccepted server payload", async () => {
  let cleared = false;
  const result = await executeAccountDeletion({
    deleteRemoteAccount: async () => ({
      status: "pending",
      deletedAt: new Date().toISOString(),
      retainedExceptions: [],
    }),
    clearLocalAccountData: async () => {
      cleared = true;
    },
  });

  assert.equal(result.ok, false);
  assert.equal(cleared, false);
});

test("executeAccountDeletion clears local data ONLY after accepted deleted receipt", async () => {
  const order = [];
  const receipt = {
    status: "deleted",
    deletedAt: "2026-12-27T07:20:00.000Z",
    retainedExceptions: ["abuse_reports_retained_for_legal_and_safety_compliance"],
  };

  const result = await executeAccountDeletion({
    deleteRemoteAccount: async () => {
      order.push("remote");
      return receipt;
    },
    clearLocalAccountData: async () => {
      order.push("clear");
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.receipt, receipt);
  assert.deepEqual(order, ["remote", "clear"]);
});
