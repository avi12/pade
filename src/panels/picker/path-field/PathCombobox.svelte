<script lang="ts">
  import { unique } from "@/lib/util/data/unique";
  import Icon from "@/lib/Icon.svelte";
  import { Command, sendMessage } from "@/lib/ipc/messaging";
  import { EMPTY_PATH_PROBE } from "@/lib/types/workspace";
  import type { TaggedPathProbe } from "@/lib/types/workspace";
  import { Key } from "@/lib/ui/keyboard/keys";
  import { collapseRow, expandRow, flipDuration } from "@/lib/ui/motion";
  import { truncationTooltip } from "@/lib/ui/tooltip/truncation-tooltip";
  import { probeWhenQuiet } from "@/lib/util/async/debounce";
  import { normalizePath } from "@/lib/util/paths";
  import { nextSegmentCompletion } from "@/panels/picker/path-field/path-completion";
  import { flip } from "svelte/animate";

  const PATH_PROBE_DEBOUNCE_MILLISECONDS = 120;

  // A folder-path text field with directory autocomplete. As the path is typed
  // the backend is probed (debounced) for what it is on disk plus its child
  // folders, which drop down as a top-layer popover listbox the user can arrow
  // through, Enter to accept, or Tab to accept-and-drill (append a separator and
  // keep completing sub-folders); Ctrl+Space fills in the next segment as far
  // as the folders on disk agree. This component owns only the typeahead; the
  // probe's full result flows back through `bind:probe` so the host builds its
  // own status/validation from it. Shared by the add-root field and the "open a
  // local folder" field so the completion behaviour has a single home.
  let {
    value = $bindable(""),
    probe = $bindable({
      path: "",
      result: EMPTY_PATH_PROBE
    }),
    name,
    id,
    inputClass = "",
    placeholder = "",
    frameAnchor,
    elInput = $bindable(null)
  }: {
    value?: string;
    probe?: TaggedPathProbe;
    // A unique key per instance - derives the listbox id, option ids, and the
    // anchor-name so two combos on one page never collide.
    name: string;
    // The input's own id, for an external `<label for=…>` to pair with.
    id?: string;
    inputClass?: string;
    placeholder?: string;
    /** An anchor-name the list spans instead of the field (the menu panel
     *  the field sits in), so long paths get the room the field's row lacks. */
    frameAnchor?: string;
    elInput?: HTMLInputElement | null;
  } = $props();

  const listboxId = $derived(`${name}-suggestions`);
  const anchorName = $derived(`--${name}-combo`);

  function optionId(index: number) {
    return `${name}-suggestion-${index}`;
  }

  let isListOpen = $state(false);
  // The selected suggestion. One option is always selected while the list is
  // visible - the reconciler effect below enforces it; -1 only while hidden.
  let activeIndex = $state(-1);
  // What was last selected, remembered across re-filters so the reconciler can
  // follow the same folder to its new position (or fall to the nearest one).
  let lastSelected: {
    directory: string;
    index: number;
  } | null = null;
  let elList = $state<HTMLUListElement | null>(null);

  // The OS path separator - appended when a highlighted suggestion is Tab-accepted
  // so the user can keep drilling into its sub-folders. The webview has no
  // `path.sep`, so read the platform the way ExplorerContextMenuToggle already does.
  const pathSeparator = navigator.userAgent.includes("Windows") ? "\\" : "/";

  const trimmed = $derived(value.trim());
  // Never echo the exact folder already typed back as a suggestion (case- and
  // trailing-separator-insensitive, so a `…\` variant is still recognised as self).
  const suggestions = $derived(
    probe.result.suggestions.filter(directory => normalizePath(directory) !== normalizePath(probe.path))
  );
  const listVisible = $derived(isListOpen && suggestions.length > 0);
  const activeId = $derived.by(() => {
    if (activeIndex < 0) {
      return undefined;
    }

    return optionId(activeIndex);
  });

  // Debounced backend probe: what the typed path is on disk (and whether its
  // parent exists) + directory completions. The result flows to the host via the
  // bound `probe`. Empty field clears it immediately; a failed probe reads as
  // nothing on disk.
  $effect(() => {
    const path = trimmed;
    if (path.length === 0) {
      probe = {
        path: "",
        result: EMPTY_PATH_PROBE
      };
      // A fresh path starts a fresh selection - don't carry one across a clear.
      lastSelected = null;
      return;
    }

    return probeWhenQuiet({
      probe: () => sendMessage(Command.WORKSPACE_PROBE_PATH, { path }),
      fallback: EMPTY_PATH_PROBE,
      delayMilliseconds: PATH_PROBE_DEBOUNCE_MILLISECONDS,
      onSettled(result) {
        probe = {
          path,
          result
        };
      }
    });
  });

  // Drive the manual popover's top-layer visibility off `listVisible`. A typeahead
  // opens on input/focus rather than a popovertarget click, so it's shown and
  // hidden imperatively; the `:popover-open` guard keeps show/hidePopover idempotent.
  $effect(() => {
    const list = elList;
    if (!list) {
      return;
    }

    const isOpen = list.matches(":popover-open");
    if (listVisible && !isOpen) {
      list.showPopover();
    } else if (!listVisible && isOpen) {
      list.hidePopover();
    }
  });

  // Move the selection - shared by the arrow keys and the reconciler, so the
  // remembered selection always matches what's highlighted.
  function select(index: number) {
    activeIndex = index;
    lastSelected = {
      directory: suggestions[index],
      index
    };
  }

  // While the list shows, one option is always selected, by one formula:
  //
  //   next = survivorIndex ≥ 0 ? survivorIndex : min(previousIndex, lastIndex)
  //
  // - a surviving option is followed by value to its new position; a vanished
  // one falls to the nearest remaining position (its old index, clamped to the
  // new end - a removed bottom selects the new bottom); no previous selection
  // means previousIndex 0, the top.
  $effect(() => {
    if (!listVisible) {
      return;
    }

    const survivorIndex = lastSelected ? suggestions.indexOf(lastSelected.directory) : -1;
    const previousIndex = lastSelected?.index ?? 0;
    const lastIndex = suggestions.length - 1;
    select(survivorIndex >= 0 ? survivorIndex : Math.min(previousIndex, lastIndex));
  });

  /** Focus the field - how a host lands the user here (the quick-start form's
   *  "New root folder…" jump, or a folder dropped on the local field). */
  export function focus() {
    elInput?.focus();
  }

  // Adopt a suggested directory - shared by the listbox rows and the Enter key,
  // so it stays a named function.
  function pick(directory: string) {
    value = directory;
    isListOpen = false;
    activeIndex = -1;
    lastSelected = null;
    elInput?.focus();
  }
</script>

<input
  bind:this={elInput}
  {id}
  style:anchor-name={anchorName}
  class="path-input {inputClass}"
  aria-activedescendant={activeId}
  aria-autocomplete="list"
  aria-controls={listboxId}
  aria-expanded={listVisible}
  autocomplete="off"
  onblur={() => (isListOpen = false)}
  onfocus={() => (isListOpen = true)}
  oninput={() => (isListOpen = true)}
  onkeydown={e => {
    // Ctrl+Space completes the next path segment as far as the folders on disk
    // agree (the one match, drilled into; or the prefix the matches share),
    // then shows the completions (IDE-style). Suppress the space it would
    // otherwise insert.
    const isCompleteChord = e.ctrlKey && e.key === Key.SPACE;
    if (isCompleteChord) {
      e.preventDefault();
      const completion = nextSegmentCompletion({
        typed: trimmed,
        probe
      });
      if (completion !== null) {
        value = completion;
        lastSelected = null;
      }

      isListOpen = true;
      return;
    }

    if (!listVisible) {
      return;
    }

    if (e.key === Key.ARROW_DOWN) {
      e.preventDefault();
      select((activeIndex + 1) % suggestions.length);
    } else if (e.key === Key.ARROW_UP) {
      e.preventDefault();
      select(activeIndex <= 0 ? suggestions.length - 1 : activeIndex - 1);
    } else if (e.key === Key.ENTER && activeIndex >= 0) {
      e.preventDefault();
      pick(suggestions[activeIndex]);
    } else if (e.key === Key.TAB && activeIndex >= 0) {
      // Accept the highlighted folder and append a separator instead of moving
      // focus, then keep the list open so the debounced probe immediately starts
      // completing that folder's sub-folders - where the selection starts fresh
      // at the top.
      e.preventDefault();
      value = suggestions[activeIndex] + pathSeparator;
      lastSelected = null;
      isListOpen = true;
    } else if (e.key === Key.ESCAPE) {
      // Handled here: an enclosing popover (the composer's project menu) must
      // not close on the same press that only dismisses the suggestions.
      e.preventDefault();
      isListOpen = false;
      activeIndex = -1;
      lastSelected = null;
    }
  }}
  {placeholder}
  role="combobox"
  spellcheck="false"
  type="text"
  bind:value
/>
<!-- Autocomplete listbox as a top-layer popover, anchored to the field with CSS
     anchor positioning: the top layer escapes the picker's own scroll clip, and
     flip-block flips it above the field near the viewport bottom, so it can never
     clip through the edge. Shown/hidden via showPopover/hidePopover from the
     `listVisible` effect (a typeahead opens on typing, not a popovertarget click). -->
<ul
  bind:this={elList}
  id={listboxId}
  style:position-anchor={anchorName}
  style:--typeahead-frame={frameAnchor}
  class="typeahead"
  class:framed={frameAnchor !== undefined}
  popover="manual"
  role="listbox"
>
  {#each unique(suggestions) as directory, index (directory)}
    <li in:expandRow out:collapseRow animate:flip={{ duration: flipDuration() }}>
      <button
        id={optionId(index)}
        class="typeahead-option"
        class:active={index === activeIndex}
        {@attach truncationTooltip({
          tooltip: directory,
          measureSelector: ".typeahead-text"
        })}
        aria-selected={index === activeIndex}
        onclick={() => pick(directory)}
        onmousedown={e => e.preventDefault()}
        role="option"
        type="button"
      >
        <Icon name="folder" size={15} />
        <span class="typeahead-text">{directory}</span>
      </button>
    </li>
  {/each}
</ul>

<style>
  /* Under the field still, but as wide as the frame it sits in (the Open
     tab's panel), so long paths get the room the field's row lacks. The
     typeahead's own shell is the picker's shared `.typeahead` (chrome.css). */
  .typeahead.framed {
    inset-block-start: anchor(bottom);
    inset-inline-start: anchor(var(--typeahead-frame) left);
    inline-size: anchor-size(var(--typeahead-frame) width);
    position-area: none;
  }
</style>
