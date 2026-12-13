<script lang="ts">
  import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
  import { rereadPresence } from "@/lib/stores/usage/accountReadings.svelte";
  import { CalendarState } from "@/lib/types/calendar";
  import type { CalendarStatus } from "@/lib/types/calendar";
  import {
    calendarLine,
    calendarOpenAddress,
    calendarProfileOf,
    calendarSyncOf,
    CONNECT_NOTES,
    DISCONNECT_NOTES,
    isCalendarConnectable,
    isCalendarConnected,
    SYNC_NOTES,
    syncLine
  } from "@/lib/usage/pacing/presence/calendar-line";
  import { openLink } from "@/lib/dashboard/open-link";
  import { onDestroy, onMount } from "svelte";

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
      now: Date.now()
    })
  );
  const upcomingHint = $derived.by(() => {
    const isEventKnown = status.state === CalendarState.enum.connected && status.nextAddress !== null;
    if (isEventKnown) {
      return "Open it in Google Calendar";
    }

    return "Opens the day. Disconnect and connect again to open the event itself";
  });
  const canSync = $derived(sync !== null && !sync.isSyncing);
  const synced = $derived(
    syncLine({
      status,
      now: Date.now()
    })
  );
  let unlisten: (() => void) | null = null;
  let isGone = false;

  onMount(async () => {
    const stop = await onMessage(EventType.CALENDAR_STATUS_CHANGED, async ({ data }) => {
      status = data;
      await rereadPresence(agent);
    });
    if (isGone) {
      stop();
      return;
    }

    unlisten = stop;
  });

  onDestroy(() => {
    isGone = true;
    unlisten?.();
  });

  // Asked each time the field comes into view (the usage panel opening), so
  // an edited .env shows up without a restart.
  function readWhenShown(element: Element) {
    const observer = new IntersectionObserver(async entries => {
      const isShown = entries.some(entry => entry.isIntersecting);
      if (isShown) {
        status = await sendMessage(Command.CALENDAR_STATUS);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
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
          onclick={async () => {
            note = "";
            note = CONNECT_NOTES[await sendMessage(Command.CALENDAR_CONNECT)];
          }}
          type="button"
        >
          Connect
        </button>
      {/if}
      {#if sync !== null}
        <button
          class="action"
          disabled={!canSync}
          onclick={async () => {
            if (canSync) {
              note = SYNC_NOTES[await sendMessage(Command.CALENDAR_SYNC)];
            }
          }}
          type="button"
        >
          Sync now
        </button>
      {/if}
      {#if isCalendarConnected(status)}
        <button
          class="action"
          onclick={async () => {
            note = "";
            note = DISCONNECT_NOTES[await sendMessage(Command.CALENDAR_DISCONNECT)];
          }}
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
      data-tooltip={upcomingHint}
      href={upcomingAddress}
      onclick={async e => {
        e.preventDefault();
        await openLink(e.currentTarget.href);
      }}
    >
      {calendarLine({
        status,
        now: Date.now()
      })}
    </a>
  {:else}
    <output class="note">
      {calendarLine({
        status,
        now: Date.now()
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
