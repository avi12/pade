// A typed request/event layer over Tauri's IPC, shaped like
// `@webext-core/messaging`: a protocol map keyed by enum members, plus
// `sendMessage` / `onMessage`. Each reply and payload is parsed with its zod
// schema, so malformed data fails loudly at the boundary rather than deep in
// the UI.

import { windowLabel } from "@/lib/ipc/platform";
import { invoke, listen } from "@/lib/ipc/tauri-ipc";
import type { z } from "@/lib/zod";

/** One protocol entry: what the caller sends in, what comes back. */
type ProtocolEntry = (data: never) => unknown;

/** A command's single argument object, or nothing for a no-argument command. */
type CommandData<Entry extends ProtocolEntry> = Parameters<Entry>;

/** An event's payload - the one argument its protocol entry takes. */
type EventPayload<Entry extends ProtocolEntry> = Parameters<Entry>[0];

/** What `onMessage` returns: call it to stop listening (at once, even while
 *  the backend is still confirming the listener); `ready()` resolves to the
 *  same function once the listener is live. */
export interface MessageSubscription {
  (): void;
  readonly ready: () => Promise<MessageSubscription>;
}

/** Hand one message to one handler. A handler that throws is reported and the
 *  rest still hear the message, so one broken panel cannot deafen the others. */
function deliver<Message>({ handler, message }: { handler: (message: Message) => void; message: Message }) {
  try {
    handler(message);
  } catch (error) {
    reportError(error);
  }
}

export function defineTauriMessaging<
  CommandProtocolMap extends { [CommandKey in keyof CommandProtocolMap]: ProtocolEntry },
  EventProtocolMap extends { [EventKey in keyof EventProtocolMap]: ProtocolEntry }
>({
  responseSchemas,
  payloadSchemas
}: {
  responseSchemas: { [CommandKey in keyof CommandProtocolMap]: z.ZodType<ReturnType<CommandProtocolMap[CommandKey]>> };
  payloadSchemas: { [EventKey in keyof EventProtocolMap]: z.ZodType<EventPayload<EventProtocolMap[EventKey]>> };
}) {
  /** Invoke `command` with its argument object (Tauri camelCases the Rust
   *  parameter names) and parse the reply with the command's schema. A Rust
   *  `Err` rejects with the backend's own message, unchanged. */
  async function sendMessage<CommandKey extends keyof CommandProtocolMap & string>(
    command: CommandKey,
    ...data: CommandData<CommandProtocolMap[CommandKey]>
  ) {
    const [argumentObject] = data;
    return responseSchemas[command].parse(
      await invoke({
        command,
        payload: argumentObject
      })
    );
  }

  type EventKeys = keyof EventProtocolMap & string;
  interface Message<EventKey extends EventKeys> {
    data: EventPayload<EventProtocolMap[EventKey]>;
  }
  type Handler<EventKey extends EventKeys> = (message: Message<EventKey>) => void;
  /** One event type's single Tauri listener and the handlers it feeds. */
  interface Channel<EventKey extends EventKeys> {
    readonly handlers: Set<Handler<EventKey>>;
    readonly unlisten: Promise<() => Promise<void>>;
  }

  /** Each event type's one live channel in this window, so a payload is
   *  parsed once however many handlers hear it. */
  const channels: { [EventKey in EventKeys]?: Channel<EventKey> } = {};

  /** Tauri's listener for `type`, fanning each parsed payload out to the
   *  channel's handlers. A failed listen drops the channel, so the next
   *  subscriber asks again, and is reported where nobody awaits `ready`. */
  function openChannel<EventKey extends EventKeys>(type: EventKey) {
    const handlers = new Set<Handler<EventKey>>();
    const unlisten = listen({
      event: type,
      target: windowLabel(),
      handler(received) {
        const message: Message<EventKey> = { data: payloadSchemas[type].parse(received.payload) };
        // Copied first: a handler may subscribe or unsubscribe as it runs.
        for (const handler of Array.from(handlers)) {
          const isStillListening = handlers.has(handler);
          if (isStillListening) {
            deliver({
              handler,
              message
            });
          }
        }
      }
    });
    const channel: Channel<EventKey> = {
      handlers,
      unlisten
    };

    async function dropIfRefused() {
      try {
        await unlisten;
      } catch (error) {
        if (channels[type] === channel) {
          delete channels[type];
        }

        reportError(error);
      }
    }

    queueMicrotask(async () => await dropIfRefused());
    channels[type] = channel;
    return channel;
  }

  /** Close `type`'s channel once its last handler has left. */
  async function closeWhenUnheard<EventKey extends EventKeys>({
    type,
    channel
  }: {
    type: EventKey;
    channel: Channel<EventKey>;
  }) {
    const isUnheard = channel.handlers.size === 0 && channels[type] === channel;
    if (!isUnheard) {
      return;
    }

    delete channels[type];
    try {
      const stop = await channel.unlisten;
      await stop();
    } catch (error) {
      reportError(error);
    }
  }

  /** Listen for `type`, parsing each payload before `handler` sees it. Scoped
   *  to this window's own label so a sibling window's targeted emit (the
   *  backend routes each window's file-watch changes back to it with `emit_to`)
   *  never leaks in; an app-wide `emit` broadcast still reaches every window's
   *  scoped listener.
   *
   *  Returns the stop function at once, so an `$effect` can return it and a
   *  component torn down before the backend confirmed the listener still stops
   *  it. Await `ready()` to listen before a first read (subscribe, then fetch),
   *  so no event lands between the two; it resolves to the same stop function. */
  function onMessage<EventKey extends EventKeys>(type: EventKey, handler: Handler<EventKey>) {
    const channel = channels[type] ?? openChannel(type);
    // Its own identity, so one handler subscribed twice is two subscriptions.
    function subscriber(message: Message<EventKey>) {
      handler(message);
    }

    channel.handlers.add(subscriber);

    let isListening = true;
    function stop() {
      if (!isListening) {
        return;
      }

      isListening = false;
      channel.handlers.delete(subscriber);
      queueMicrotask(
        async () =>
          await closeWhenUnheard({
            type,
            channel
          })
      );
    }

    async function whenListening() {
      await channel.unlisten;
      return subscription;
    }

    // Asked for, not made up front, so a subscriber that never awaits it
    // leaves no unhandled rejection behind when the listen is refused.
    const subscription: MessageSubscription = Object.assign(stop, { ready: whenListening });
    return subscription;
  }

  return {
    onMessage,
    sendMessage
  };
}
