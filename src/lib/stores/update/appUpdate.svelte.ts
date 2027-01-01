// The "install the MSIX" notice, as this window sees it (the watch itself runs in
// `update.rs`): the running version and a newer release, if one was found. A
// release that turns up is announced with a toast.

import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";
import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import { showToast } from "@/lib/stores/ui/toast.svelte";
import type { UpdateStatus } from "@/lib/types/update";
import { INSTALL_MSIX_NOTICE } from "@/lib/update/status-line";
import { latestOnly } from "@/lib/util/async/latest-only";
import { errorMessage } from "@/lib/util/errors/errors";

let status = $state<UpdateStatus | null>(null);
let isChecking = $state(false);
let stopWatching: MessageSubscription | undefined;
/** The newest word on the update wins: an announcement pushed while a status
 *  read or a check was in flight supersedes that older answer. */
const settleStatus = latestOnly();

async function adoptStatus(promise: Promise<UpdateStatus>) {
  const answer = await settleStatus({
    promise,
    isCurrent: () => true
  });
  if (answer.isFresh) {
    status = answer.value;
  }
}

/** The update state (reactive) - null until the backend first answers. */
export const appUpdate = {
  get status() {
    return status;
  },
  get isChecking() {
    return isChecking;
  }
};

/** Read the state once and follow the backend's announcements. A refused
 *  listen rejects and leaves the next call free to retry. */
export async function watchAppUpdate() {
  if (stopWatching) {
    return;
  }

  const subscription = onMessage(EventType.UPDATE_AVAILABLE, async ({ data }) => {
    showToast(INSTALL_MSIX_NOTICE);
    await adoptStatus(Promise.resolve(data));
  });
  stopWatching = subscription;
  try {
    await subscription.ready();
  } catch (error) {
    subscription();
    const isStillOwn = stopWatching === subscription;
    if (isStillOwn) {
      stopWatching = undefined;
    }

    throw error;
  }

  await adoptStatus(sendMessage(Command.UPDATE_STATUS));
}

/** Look for a newer release now; a failure is shown, not thrown. */
export async function checkForUpdate() {
  isChecking = true;
  try {
    await adoptStatus(sendMessage(Command.UPDATE_CHECK));
  } catch (error) {
    showToast(
      `Could not check for updates - ${errorMessage({
        error,
        fallback: "no answer from GitHub"
      })}`
    );
  } finally {
    isChecking = false;
  }
}
