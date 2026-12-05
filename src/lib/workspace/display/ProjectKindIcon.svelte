<script lang="ts">
  import Icon from "@/lib/Icon.svelte";
  import type { IconName } from "@/lib/icon-name";
  import { observeProjectIcon, projectIcon } from "@/lib/stores/workspace/project-rows/projectIcons.svelte";
  import { observeProjectKind, projectKind } from "@/lib/stores/workspace/project-rows/projectKinds.svelte";
  import {
    observeProjectLanguages,
    projectLanguageShares
  } from "@/lib/stores/workspace/project-rows/projectLanguages.svelte";
  import { languageIcon, languageIconOf } from "@/lib/workspace/display/language-icon";

  // A project row's icon: the project's own (favicon, app or package icon) once
  // it is read, else the logo of the language most of its source is in (a Gradle project of Kotlin shows Kotlin, not Java). Until that count
  // lands - and for a folder with no countable source - the project files'
  // guess stands in, then a plain folder.
  const FOLDER_ICON: IconName = "folder";

  const { path, size = 16 }: {
    path: string;
    size?: number;
  } = $props();
  const kind = $derived(projectKind(path));
  const biggestLanguage = $derived(projectLanguageShares(path)?.[0]?.language);
  const icon = $derived.by(() => {
    if (biggestLanguage) {
      return languageIconOf(biggestLanguage);
    }

    if (kind) {
      return languageIcon(kind);
    }

    return FOLDER_ICON;
  });
  const isLanguageKnown = $derived(Boolean(biggestLanguage ?? kind));
  // A picture the webview can't decode gives the row back to the logo.
  let brokenUrl = $state<string>();
  const ownIconUrl = $derived.by(() => {
    const url = projectIcon(path)?.dataUrl;
    if (url === brokenUrl) {
      return undefined;
    }

    return url;
  });
</script>

<span
  class="project-kind-icon"
  {@attach observeProjectKind({ path })}
  {@attach observeProjectLanguages({ path })}
  {@attach observeProjectIcon({ path })}
  aria-hidden="true"
  data-brand={isLanguageKnown && !ownIconUrl ? icon : undefined}
>
  {#if ownIconUrl}
    <img alt="" onerror={() => (brokenUrl = ownIconUrl)} src={ownIconUrl} />
  {:else}
    <Icon name={icon} {size} />
  {/if}
</span>

<style>
  .project-kind-icon {
    display: inline-grid;
    flex: 0 0 auto;
    place-items: center;

    /* A host row may draw it smaller (the rail under Cyberpunk); the glyph
       is sized by the box's font. */
    block-size: var(--project-kind-icon-size, 20px);
    inline-size: var(--project-kind-icon-size, 20px);
    color: var(--brand-color, var(--on-surface-variant));
    font-size: var(--project-kind-icon-size, inherit);

    /* A project's own picture fills the box; the language glyph is drawn
       smaller inside it. */
    & img {
      object-fit: contain;
      block-size: 100%;
      inline-size: 100%;
    }
  }
</style>
