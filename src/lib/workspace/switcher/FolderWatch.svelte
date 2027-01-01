<script lang="ts">
  import { EventType, onMessage } from "@/lib/ipc/messaging";
  import { watchDirectories } from "@/lib/stores/window/watched-directories";
  import { debounced } from "@/lib/util/async/debounce";
  import { watchedDirectories } from "@/panels/picker/roots/project-roots";
  import { untrack } from "svelte";

  // The left rail's eyes on the folders it lists, so one deleted or renamed
  // outside PADE leaves the list while it is on screen. It watches the PARENTS
  // of the listed projects, never the projects - a watch holds a handle on its
  // folder, and a handle on a project is the very thing that would stop it
  // being deleted - and only while `isActive`, so a closed menu holds nothing.
  const { projects, isActive, onvanish }: {
    projects: string[];
    isActive: boolean;
    /** A listed folder may have gone - forget the vanished ones. */
    onvanish: () => Promise<void>;
  } = $props();

  /** A delete lands as several events; act once it has settled. */
  const SETTLE_MILLISECONDS = 250;

  // The window's one watch owner sends these alongside the picker's folders,
  // so neither wipes the other's watch.
  $effect(() => {
    if (!isActive) {
      return;
    }

    return watchDirectories({
      dirs: watchedDirectories({
        roots: [],
        recentProjects: projects
      }),
      onError: error => console.warn("pade: could not watch the switcher's folders", error)
    });
  });

  // A folder that went while the menu was closed is caught as it opens.
  $effect(() => {
    if (isActive) {
      untrack(onvanish);
    }
  });

  const settle = debounced({
    task: () => onvanish(),
    delayMilliseconds: SETTLE_MILLISECONDS
  });

  $effect(() => {
    const stop = onMessage(EventType.DIRECTORIES_CHANGED, () => settle.schedule());
    return () => {
      settle.cancel();
      stop();
    };
  });
</script>
