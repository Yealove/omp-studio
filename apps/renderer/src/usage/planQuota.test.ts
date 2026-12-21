import { describe, expect, it } from "vitest";
import type { AccountStatusResult } from "@omp-studio/studio-protocol";
import { quotaRowsFor } from "./planQuota";

const limit = { id: "l", label: "Limit", status: "ok", usedFraction: 0.25 };

function status(): AccountStatusResult {
  return {
    refreshing: false,
    usageUnavailable: false,
    truncated: false,
    accounts: [
      { id: "beta-inactive", provider: "beta", label: "beta-b", active: false, limits: [limit] },
      { id: "alpha-active", provider: "alpha", label: "alpha-a", active: true, limits: [limit] },
      { id: "beta-active", provider: "beta", label: "beta-a", active: true, limits: [limit] },
      { id: "alpha-inactive", provider: "alpha", label: "alpha-b", active: false, limits: [limit] },
      { id: "gamma", provider: "gamma", label: "gamma-a", active: true, limits: [limit] },
    ],
    unassigned: [],
  } as unknown as AccountStatusResult;
}

describe("quotaRowsFor", () => {
  it("groups accounts from the same provider together and keeps active accounts first within each provider", () => {
    const rows = quotaRowsFor(status(), { showAll: true, zh: false });
    expect(rows.map(row => row.id)).toEqual([
      "beta-active",
      "beta-inactive",
      "alpha-active",
      "alpha-inactive",
      "gamma",
    ]);
  });
});
