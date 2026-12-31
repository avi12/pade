<script lang="ts">
  import Icon from "@/lib/Icon.svelte";
  import { publishIdeBridge } from "@/lib/ide/ideBridge.svelte";
  import { Command, sendMessage } from "@/lib/ipc/messaging";
  import {
    hasWindowedEditor,
    refreshEditors,
    windowedEditorFor
  } from "@/lib/stores/workspace/active-project/editors.svelte";
  import type { Ide } from "@/lib/types/editor";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";

  // A picker row's "open this project in your editor" button. It stays a plain,
  // static button - the project's configured ranking is loaded only when clicked
  // through the same shared store Change Feed uses, never per row on render, so a
  // rootful of rows never blocks the UI. Shown whenever a GUI editor is installed
  // (a console editor needs a TTY the picker lacks, so it launches from the
  // workspace). Shared by the Recent and Root rows (its one home, so the
  // editor-open action isn't also duplicated in the row's ⋯ menu).
  const { path, name, ides }: {
    path: string;
    name: string;
    ides: Ide[];
  } = $props();

  const hasGuiEditor = $derived(hasWindowedEditor(ides));
  // True only while a click's best-fit lookup is in flight - the button reflects
  // it (disabled + dimmed) so the ~second `ide_suggest` takes doesn't read as a
  // dead click, and a second click can't stack another lookup.
  let isBusy = $state(false);
</script>

{#if hasGuiEditor}
  <button
    class="open-ide"
    class:busy={isBusy}
    {@attach hint(() => "Open in editor")}
    aria-label={`Open ${name} in editor`}
    disabled={isBusy}
    onclick={async () => {
      if (isBusy) {
        return;
      }

      isBusy = true;
      try {
        await refreshEditors(path);
        const editor = windowedEditorFor({
          path,
          fallback: ides
        });
        if (!editor) {
          return;
        }

        await publishIdeBridge(path);
        await sendMessage(Command.IDE_OPEN, {
          command: editor.command,
          path
        });
      } finally {
        isBusy = false;
      }
    }}
  ><Icon name="code" size={16} /></button>
{/if}

<style>
  /* Per-row quick action: open the project in its best-fit editor (resolved on
     click) - the visible twin of the workspace topbar's "Open in <editor>" button,
     so a project opens in your editor without going through the ⋯ menu. */
  .open-ide {
    display: inline-flex;
    flex: none;
    justify-content: center;
    align-items: center;
    block-size: 32px;
    inline-size: 32px;
    padding: 0;
    border-radius: var(--radius-full);
    background: transparent;
    color: var(--on-surface-variant);
    cursor: pointer;
    transition:
      background 150ms var(--ease),
      opacity 150ms var(--ease);

    &:hover {
      background: var(--surface-3);
      filter: none;
    }

    &.busy {
      opacity: 0.55;
      cursor: default;
    }
  }
</style>
