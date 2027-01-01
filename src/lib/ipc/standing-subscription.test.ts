import { describe, expect, it } from "vitest";

import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";
import { fakeSubscription } from "@/lib/ipc/fake-subscription";
import { standingSubscription } from "@/lib/ipc/standing-subscription";

function refusedSubscription(onStop: () => void) {
  const subscription: MessageSubscription = Object.assign(() => onStop(), {
    async ready() {
      throw new Error("listen refused");
    }
  });
  return subscription;
}

describe("standingSubscription", () => {
  it("opens once however often it is ensured", async () => {
    let opened = 0;
    const ensure = standingSubscription(() => {
      opened += 1;
      return fakeSubscription();
    });
    await Promise.all([ensure(), ensure()]);
    await ensure();

    expect(opened).toBe(1);
  });

  it("opens afresh after a refused listen instead of staying deaf", async () => {
    let opened = 0;
    let stopped = 0;
    const ensure = standingSubscription(() => {
      opened += 1;

      if (opened === 1) {
        return refusedSubscription(() => {
          stopped += 1;
        });
      }

      return fakeSubscription();
    });
    await expect(ensure()).rejects.toThrow("listen refused");
    await ensure();

    expect(opened).toBe(2);
    expect(stopped).toBe(1);
  });
});
