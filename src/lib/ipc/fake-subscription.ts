// A stand-in for what `onMessage` returns, for tests that fake the messaging
// module: the stop function, with `ready()` already resolved to it.
import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";

/** `stop` shaped as a live `onMessage` subscription. */
export function fakeSubscription(stop: () => void = () => undefined) {
  const subscription: MessageSubscription = Object.assign(() => stop(), {
    ready: async () => subscription
  });
  return subscription;
}
