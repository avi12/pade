// The "install the MSIX" notice, as this window sees it (the watch itself runs in
// `update.rs`): the running version and a newer release, if one was found. A
// release that turns up is announced with a toast.

import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import { standingSubscription } from "@/lib/ipc/standing-subscription";
import { showToast } from "@/lib/stores/ui/toast.svelte";
import type { UpdateStatus } from "@/lib/types/update";
import { INSTALL_MSIX_NOTICE } from "@/lib/update/status-line";
import { latestOnly } from "@/lib/util/async/latest-only";
import { errorMessage } from "@/lib/util/errors/errors";

let status = $state<UpdateStatus | null>(null);
let isChecking = $state(false);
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

const ensureAnnouncements = standingSubscription(() =>
  onMessage(EventType.UPDATE_AVAILABLE, async ({ data }) => {
    showToast(INSTALL_MSIX_NOTICE);
    await adoptStatus(Promise.resolve(data));
  })
);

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
  await ensureAnnouncements();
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
