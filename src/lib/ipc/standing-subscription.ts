// A subscription a store keeps for the app's lifetime, opened on the first ask.
// A listen the backend refuses is dropped rather than remembered, so the next
// ask opens it afresh instead of leaving the store deaf for good.
import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";

/** Returns `ensure()`: it opens the subscription once and resolves when it is
 *  live; after a refused listen, the next call tries again. */
export function standingSubscription(open: () => MessageSubscription) {
  let current: MessageSubscription | null = null;

  return async function ensure() {
    const subscription = current ?? open();
    current = subscription;

    try {
      await subscription.ready();
    } catch (error) {
      subscription();

      if (current === subscription) {
        current = null;
      }

      throw error;
    }
  };
}
