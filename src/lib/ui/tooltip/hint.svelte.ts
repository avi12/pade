// A hover and keyboard hint through the platform: the trigger points at a
// `popover="hint"` with `interestfor`, so the browser itself opens it on
// interest (hover, keyboard focus, long press), closes it when interest is lost,
// anchors it to the trigger and stacks it in the top layer, where no scroll
// container, sticky row, transform or other [popover] can clip or cover it.
// Interest invokers are enabled buttons and links that sit in no other one;
// any other trigger (a resize grip, a mark inside a row's button, a disabled
// button saying why) opens the same hint from hover and keyboard focus.

import { overflowTooltipState } from "@/lib/ui/tooltip/overflow-tooltip.svelte";

// The user's font picks are bound below the root (App), out of reach of a hint
// in the body, so an opening hint takes them from its trigger.
const FONT_PROPERTIES = ["--font-ui", "--font-monospace"];
const HINT_CLASS = "tooltip-hint";
const HINT_ID_PREFIX = "tooltip-hint-";
const INTEREST_FOR_ATTRIBUTE = "interestfor";
// The browser opens a hint but does not anchor it to its interest invoker, so
// the trigger is named an anchor once its hint opens, beside any anchor name
// it already has (a button its menu hangs from).
const ANCHOR_NAME_PREFIX = "--tooltip-hint-";
const ANCHOR_NAME_PROPERTY = "anchor-name";
const POSITION_ANCHOR_PROPERTY = "position-anchor";
const NO_ANCHOR = "none";
const OPEN_STATE = "open";
const HINT_POPOVER = "hint";
/** Marks every hint trigger, so a hint steps aside over a nested one. */
export const HINT_TRIGGER_ATTRIBUTE = "data-hint";
const NESTED_HINT_SELECTOR = `[${HINT_TRIGGER_ATTRIBUTE}]:hover`;
const INTEREST_INVOKER_SELECTOR = ":is(button, a[href]):not(:disabled)";
const INVOKER_ANCESTOR_SELECTOR = "button, a[href]";
// The delay a hint waits for, set once in CSS as the `interest-delay` the
// browser honours, and read from there by the fallback.
const INTEREST_DELAY_PROPERTY = "interest-delay-start";
const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_UNIT = "s";
const MILLISECONDS_UNIT = "ms";
const FOCUS_VISIBLE_SELECTOR = ":focus-visible";
const POPOVER_OPEN_SELECTOR = ":popover-open";
// While a control's menu or details are open its hints would sit under them:
// a dropdown trigger (and the hints inside it, like the usage pill's limits)
// while its `.menu-host` menu is open, and a tab's own controls while its
// pacing details are open.
const QUIET_SELECTOR = [
  ".menu-host:has([popover]:popover-open) .menu-trigger:not([popover] *)",
  ".menu-host:has([popover]:popover-open) .menu-trigger:not([popover] *) *",
  "[data-session-tab]:has(.pacing-popover:popover-open) :not([popover] *)"
].join(", ");

let nextHintId = 0;

/** Whether the browser opens `elTrigger`'s hint by itself. */
function isInterestInvoker(elTrigger: HTMLElement) {
  const isInvoker = elTrigger.matches(INTEREST_INVOKER_SELECTOR);
  const isNested = elTrigger.parentElement?.closest(INVOKER_ANCESTOR_SELECTOR) !== null;
  return isInvoker && !isNested;
}

/** A CSS time ("0.4s", "400ms") in milliseconds; 0 for anything else. */
export function millisecondsOf(time: string) {
  const delay = time.trim();
  const amount = parseFloat(delay);
  if (Number.isNaN(amount)) {
    return 0;
  }

  if (delay.endsWith(MILLISECONDS_UNIT)) {
    return amount;
  }

  return delay.endsWith(SECONDS_UNIT) ? amount * MILLISECONDS_PER_SECOND : 0;
}

function interestDelay(elTrigger: HTMLElement) {
  return millisecondsOf(getComputedStyle(elTrigger).getPropertyValue(INTEREST_DELAY_PROPERTY));
}

/** Attachment giving an element the hint `text()` reads; an empty text means
 *  no hint. A text that changes while the hint shows (a timer, a state word)
 *  reads live. */
export function hint(text: () => string) {
  return (elTrigger: HTMLElement) => {
    const elHint = document.createElement("span");
    elHint.id = `${HINT_ID_PREFIX}${++nextHintId}`;
    elHint.className = HINT_CLASS;
    elHint.popover = HINT_POPOVER;
    const anchorName = `${ANCHOR_NAME_PREFIX}${nextHintId}`;
    elHint.style.setProperty(POSITION_ANCHOR_PROPERTY, anchorName);
    document.body.append(elHint);
    // The trigger keeps the name after its hint closes, since the hint fades out
    // in place (the shared [popover] exit), and lets go of it only on teardown.
    function othersOf(anchorNames: string) {
      return anchorNames
        .split(",")
        .map(name => name.trim())
        .filter(name => name !== "" && name !== anchorName && name !== NO_ANCHOR)
        .join(", ");
    }

    function releaseAnchor() {
      const others = othersOf(elTrigger.style.getPropertyValue(ANCHOR_NAME_PROPERTY));
      if (others === "") {
        elTrigger.style.removeProperty(ANCHOR_NAME_PROPERTY);
      } else {
        elTrigger.style.setProperty(ANCHOR_NAME_PROPERTY, others);
      }
    }

    const controller = new AbortController();
    const { signal } = controller;
    elHint.addEventListener(
      "beforetoggle",
      event => {
        const isOpening = event.newState === OPEN_STATE;
        if (!isOpening) {
          return;
        }

        // A nested hint, or a clipped line's bubble inside the trigger, already
        // speaks for the pointer.
        const isSpokenFor =
          elTrigger.querySelector(NESTED_HINT_SELECTOR) !== null || overflowTooltipState.active !== null;
        const isQuiet = elTrigger.matches(QUIET_SELECTOR) || isSpokenFor;
        if (isQuiet) {
          event.preventDefault();
          return;
        }

        const triggerStyle = getComputedStyle(elTrigger);
        for (const property of FONT_PROPERTIES) {
          elHint.style.setProperty(property, triggerStyle.getPropertyValue(property));
        }

        const ownAnchorNames = othersOf(triggerStyle.getPropertyValue(ANCHOR_NAME_PROPERTY));
        const hasOwnAnchor = ownAnchorNames !== "";
        elTrigger.style.setProperty(
          ANCHOR_NAME_PROPERTY,
          hasOwnAnchor ? `${ownAnchorNames}, ${anchorName}` : anchorName
        );
      },
      { signal }
    );

    let pendingShow: ReturnType<typeof setTimeout> | undefined;
    function hide() {
      clearTimeout(pendingShow);
      elHint.hidePopover();
    }

    function show() {
      const isShowable = elHint.textContent !== "" && !elHint.matches(POPOVER_OPEN_SELECTOR);
      if (isShowable) {
        elHint.showPopover();
      }
    }

    elTrigger.addEventListener(
      "pointerenter",
      () => {
        if (!isInterestInvoker(elTrigger)) {
          clearTimeout(pendingShow);
          pendingShow = setTimeout(show, interestDelay(elTrigger));
        }
      },
      { signal }
    );
    elTrigger.addEventListener(
      "focusin",
      event => {
        const isKeyboardFocus = event.target === elTrigger && elTrigger.matches(FOCUS_VISIBLE_SELECTOR);
        const isOursToShow = isKeyboardFocus && !isInterestInvoker(elTrigger);
        if (isOursToShow) {
          show();
        }
      },
      { signal }
    );
    elTrigger.addEventListener("pointerleave", hide, { signal });
    elTrigger.addEventListener("focusout", hide, { signal });
    // A press acts on the control; its hint has said its piece.
    elTrigger.addEventListener("pointerdown", hide, { signal });
    elTrigger.toggleAttribute(HINT_TRIGGER_ATTRIBUTE, true);

    $effect(() => {
      const current = text();
      elHint.textContent = current;

      if (current === "") {
        hide();
        elTrigger.removeAttribute(INTEREST_FOR_ATTRIBUTE);
        return;
      }

      elTrigger.setAttribute(INTEREST_FOR_ATTRIBUTE, elHint.id);
    });

    return () => {
      clearTimeout(pendingShow);
      controller.abort();
      elTrigger.removeAttribute(HINT_TRIGGER_ATTRIBUTE);
      releaseAnchor();
      elTrigger.removeAttribute(INTEREST_FOR_ATTRIBUTE);
      elHint.remove();
    };
  };
}
