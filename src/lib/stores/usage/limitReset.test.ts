import { beforeEach, describe, expect, it, vi } from "vitest";

import { Command } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";
import { showToast, toastText } from "@/lib/stores/ui/toast.svelte";
import {
  askToResetLimits,
  cancelLimitReset,
  confirmLimitReset,
  limitResetConfirmation,
  limitResetOffers,
  refreshLimitResetOffers
} from "@/lib/stores/usage/limitReset.svelte";
import type { LimitReset } from "@/lib/types/usage";

const mocks = vi.hoisted(() => ({
  sendMessage: vi.fn<(command: string, data?: unknown) => Promise<unknown>>(),
  limitResetOffers: vi.fn<() => Promise<LimitReset[]>>(),
  claimLimitReset: vi.fn<
    () => Promise<{
      reset: boolean;
      result: string;
      reason?: string | null;
    }>
  >()
}));

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  sendMessage: mocks.sendMessage
}));

function routeMessage(command: string) {
  if (command === Command.LIMIT_RESET_OFFERS) {
    return mocks.limitResetOffers();
  }

  if (command === Command.LIMIT_RESET_CLAIM) {
    return mocks.claimLimitReset();
  }

  throw new Error(`unexpected command ${command}`);
}

const launchReset: LimitReset = {
  grantId: "opus55-launch-promax-20260921",
  label: "Claude Opus 5.5 launch: one usage-limit reset for Pro and Max",
  resetsLeft: 1,
  endsAt: "2026-10-22T16:00:00+00:00",
  kind: "full",
  hasUsageToClear: true
};

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.sendMessage.mockImplementation(routeMessage);
  mocks.limitResetOffers.mockResolvedValue([launchReset]);
  await refreshLimitResetOffers();
  cancelLimitReset();
});

describe("the free limit reset", () => {
  it("offers the account's reset with how many are left", () => {
    expect(limitResetOffers().map(offer => offer.grantId)).toEqual([launchReset.grantId]);
  });

  it("only asks, never spends, when the reset is requested", () => {
    askToResetLimits(launchReset.grantId);

    expect(limitResetConfirmation().isOpen).toBe(true);
    expect(mocks.claimLimitReset).not.toHaveBeenCalled();
  });

  it("spends the reset once confirmed, then re-reads the account", async () => {
    mocks.claimLimitReset.mockResolvedValue({
      reset: true,
      result: "reset"
    });
    mocks.limitResetOffers.mockResolvedValue([]);
    const onreset = vi.fn(async () => {});
    askToResetLimits(launchReset.grantId);

    await confirmLimitReset(onreset);

    expect(mocks.sendMessage).toHaveBeenCalledWith(Command.LIMIT_RESET_CLAIM, { grantId: launchReset.grantId });
    expect(onreset).toHaveBeenCalled();
    expect(limitResetConfirmation().isOpen).toBe(false);
    expect(limitResetOffers()).toEqual([]);
  });

  it("stays open with the reason when the server refuses", async () => {
    mocks.claimLimitReset.mockResolvedValue({
      reset: false,
      result: "ineligible",
      reason: "not_limited"
    });
    askToResetLimits(launchReset.grantId);

    await confirmLimitReset(vi.fn(async () => {}));

    expect(limitResetConfirmation()).toMatchObject({
      isOpen: true,
      isClaiming: false,
      failure: "Not reset: not_limited"
    });
  });

  it("stays open with an error when Claude can't be reached", async () => {
    mocks.claimLimitReset.mockRejectedValue(new Error("offline"));
    askToResetLimits(launchReset.grantId);

    await confirmLimitReset(vi.fn(async () => {}));

    expect(limitResetConfirmation().failure).toBeTruthy();
    expect(limitResetConfirmation().isOpen).toBe(true);
  });
});

describe("announcing a free limit reset", () => {
  it("toasts the first time a reset shows up, and not again for the same one", async () => {
    const freshReset = {
      ...launchReset,
      grantId: "another-launch-grant"
    };
    mocks.limitResetOffers.mockResolvedValue([freshReset]);

    await refreshLimitResetOffers();
    expect(toastText()).toContain("full reset is available");

    showToast("");
    await refreshLimitResetOffers();
    expect(toastText()).toBe("");
  });
});

describe("several kinds of reset", () => {
  const fableReset: LimitReset = {
    grantId: "launch-2610-fable",
    label: "New model launch: one Fable reset",
    resetsLeft: 3,
    endsAt: "2027-03-09T07:59:00+00:00",
    kind: "fable",
    hasUsageToClear: true
  };

  beforeEach(async () => {
    mocks.limitResetOffers.mockResolvedValue([fableReset, launchReset]);
    await refreshLimitResetOffers();
  });

  it("opens on the kind whose button was pressed, and spends that one", async () => {
    mocks.claimLimitReset.mockResolvedValue({
      reset: true,
      result: "reset"
    });
    askToResetLimits(fableReset.grantId);
    expect(limitResetConfirmation().chosen?.grantId).toBe(fableReset.grantId);

    await confirmLimitReset(vi.fn(async () => {}));

    expect(mocks.sendMessage).toHaveBeenCalledWith(Command.LIMIT_RESET_CLAIM, { grantId: fableReset.grantId });
  });

  it("never spends a kind with nothing to clear", async () => {
    mocks.limitResetOffers.mockResolvedValue([
      {
        ...fableReset,
        hasUsageToClear: false
      },
      launchReset
    ]);
    await refreshLimitResetOffers();

    askToResetLimits(fableReset.grantId);
    await confirmLimitReset(vi.fn(async () => {}));
    expect(mocks.claimLimitReset).not.toHaveBeenCalled();
  });
});

describe("a read of the offers racing a claim", () => {
  it("drops a read asked before the reset was spent, even when it lands after", async () => {
    const earlyAnswer = Promise.withResolvers<LimitReset[]>();
    mocks.limitResetOffers.mockImplementationOnce(async () => earlyAnswer.promise);
    const earlyRead = refreshLimitResetOffers();
    mocks.limitResetOffers.mockResolvedValue([]);
    mocks.claimLimitReset.mockResolvedValue({
      reset: true,
      result: "reset"
    });
    askToResetLimits(launchReset.grantId);
    await confirmLimitReset(async () => undefined);
    expect(limitResetOffers()).toEqual([]);

    earlyAnswer.resolve([launchReset]);
    await earlyRead;

    expect(limitResetOffers()).toEqual([]);
  });
});
