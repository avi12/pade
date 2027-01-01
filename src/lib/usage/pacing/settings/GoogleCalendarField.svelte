<script lang="ts">
  import { Command, sendMessage } from "@/lib/ipc/messaging";
  import { rereadPresence } from "@/lib/stores/usage/accountReadings.svelte";
  import { CalendarState } from "@/lib/types/calendar";
  import type { CalendarStatus } from "@/lib/types/calendar";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";
  import { minuteTime } from "@/lib/usage/clock";
  import {
    calendarLine,
    calendarOpenAddress,
    calendarOpenHint,
    calendarProfileOf,
    calendarSyncOf,
    CONNECT_NOTES,
    DISCONNECT_NOTES,
    isCalendarConnectable,
    isCalendarConnected,
    SYNC_NOTES,
    syncLine
  } from "@/lib/usage/pacing/presence/calendar-line";
  import { followCalendarStatus } from "@/lib/usage/pacing/settings/calendar-status-feed";
  import { openLink } from "@/lib/dashboard/open-link";
  import { createSerialQueue } from "@/lib/util/async/serial-queue";

  // The optional Google Calendar connection under the away switch: connect with
  // the user's own client, where it stands, and disconnect.
  const { agent }: {
    /** The active agent, whose presence is read again when this changes. */
    agent: string;
  } = $props();

  let status = $state<CalendarStatus>({ state: CalendarState.enum.disconnected });
  /** What the last connect or disconnect has to add. */
  let note = $state("");
  const isConnecting = $derived(status.state === CalendarState.enum.connecting);
  const sync = $derived(calendarSyncOf(status));
  const profile = $derived(calendarProfileOf(status));
  const upcomingAddress = $derived(
    calendarOpenAddress({
      status,
      now: minuteTime()
    })
  );
  const upcomingHint = $derived(calendarOpenHint(status));
  const canSync = $derived(sync !== null && !sync.isSyncing);
  const synced = $derived(
    syncLine({
      status,
      now: minuteTime()
    })
  );
  // The connect, sync and disconnect buttons run one at a time, so the note
  // always says what the last of them did.
  const enqueueAction = createSerialQueue();

  async function runAction(action: () => Promise<string>) {
    await enqueueAction(async () => {
      note = "";
      note = await action();
    });
  }

  // Follows the status events for as long as the field lives, and reads it
  // afresh each time the field comes into view (the usage panel opening), so
  // an edited .env shows up without a restart.
  function readWhenShown(element: Element) {
    const feed = followCalendarStatus({
      onStatus(next) {
        status = next;
      },
      onChange: async () => await rereadPresence(agent)
    });
    const observer = new IntersectionObserver(async entries => {
      const isShown = entries.some(entry => entry.isIntersecting);
      if (isShown) {
        await feed.read();
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      feed.stop();
    };
  }
</script>

<div class="field" {@attach readWhenShown}>
  <div class="field-row">
    <span class="field-label">Google Calendar</span>
    <span class="actions">
      {#if isConnecting}
        <button class="action" onclick={async () => await sendMessage(Command.CALENDAR_CANCEL_CONNECT)} type="button">
          Cancel
        </button>
      {/if}
      {#if isCalendarConnectable(status)}
        <button
          class="action"
          onclick={async () => await runAction(async () => CONNECT_NOTES[await sendMessage(Command.CALENDAR_CONNECT)])}
          type="button"
        >
          Connect
        </button>
      {/if}
      {#if sync !== null}
        <button
          class="action"
          disabled={!canSync}
          onclick={async () =>
            canSync &&
              (await enqueueAction(async () => {
                note = SYNC_NOTES[await sendMessage(Command.CALENDAR_SYNC)];
              }))}
          type="button"
        >
          Sync now
        </button>
      {/if}
      {#if isCalendarConnected(status)}
        <button
          class="action"
          onclick={async () => await runAction(async () => DISCONNECT_NOTES[await sendMessage(Command.CALENDAR_DISCONNECT)])}
          type="button"
        >
          Disconnect
        </button>
      {/if}
    </span>
  </div>
  {#if profile}
    <span class="account">
      {#if profile.picture}
        <img class="avatar" alt="" src={profile.picture} />
      {/if}
      <span class="account-name">{profile.name}</span>
    </span>
  {/if}
  {#if upcomingAddress}
    <a
      class="note upcoming"
      {@attach hint(() => upcomingHint)}
      href={upcomingAddress}
      onclick={async e => {
        e.preventDefault();
        await openLink(e.currentTarget.href);
      }}
    >
      {calendarLine({
        status,
        now: minuteTime()
      })}
    </a>
  {:else}
    <output class="note">
      {calendarLine({
        status,
        now: minuteTime()
      })}
    </output>
  {/if}
  {#if synced}
    <output class="note">{synced}</output>
  {/if}
  {#if note}
    <output class="note">{note}</output>
  {/if}
  <span class="note">Reads only when your main calendar is busy. An event counts as away only when Windows doesn't see you here</span>
</div>

<style>
  .account {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .avatar {
    object-fit: cover;
    block-size: 1.5rem;
    inline-size: 1.5rem;
    border-radius: 50%;
  }

  .upcoming {
    /* A box hugging its text, so the tooltip centers under the link rather than
       under the union of an inline link's wrapped lines */
    display: block;
    inline-size: fit-content;
    color: var(--primary);
    text-decoration: underline;
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  .account-name {
    color: var(--on-surface);
    font-size: 0.75rem;
  }

  .actions {
    display: flex;
    gap: 6px;
  }

  .action {
    padding-block: 5px;
    padding-inline: 10px;
    border: 1px solid var(--outline);
    border-radius: var(--radius-small);
    background: none;
    color: var(--on-surface);
    font-size: 0.6875rem;
    cursor: pointer;

    &:disabled {
      opacity: 0.5;
      cursor: default;
    }

    &:enabled:hover {
      background: color-mix(in sRGB, var(--on-surface) 8%, transparent);
    }
  }
</style>
