<script lang="ts">
  import Icon from "@/lib/Icon.svelte";
  import { Command, sendMessage } from "@/lib/ipc/messaging";
  import type { OpenTarget } from "@/lib/types/window";
  import {
    isCloneUrl,
    isGitSecret,
    isGitUsername,
    isProjectName,
    isSshCloneUrl,
    repositoryFolderName
  } from "@/lib/validate";
  import { probeWhenQuiet } from "@/lib/util/async/debounce";
  import { cloneRepository } from "@/panels/picker/clone/clone-repository";
  import CloneCredentials from "@/panels/picker/clone/CloneCredentials.svelte";
  import CloneUrlField from "@/panels/picker/clone/CloneUrlField.svelte";
  import RootSelect from "@/panels/picker/roots/RootSelect.svelte";

  // The Clone tab's form, once git is known to be installed: repository URL
  // (probed live for reachability), target root + folder name (auto-filled from
  // the repository), and HTTPS credentials when SSH can't authenticate.
  let { roots, hasSshKey, onopen, onnewroot, createIn = $bindable("") }: {
    roots: string[];
    hasSshKey: boolean;
    onopen: (target: OpenTarget) => void;
    onnewroot: () => void;
    createIn?: string;
  } = $props();

  const REMOTE_PROBE_DEBOUNCE_MILLISECONDS = 500;

  let cloneUrl = $state("");
  // What the user typed as the folder name; until then it follows the URL.
  let typedCloneName = $state<string | null>(null);
  let cloneUsername = $state("");
  let clonePassword = $state("");
  let isCloning = $state(false);
  let cloneError = $state("");

  // The latest reachability answer, tagged with the URL it described - the
  // folder name auto-fills only once the repository itself has answered, not
  // from URL shape alone.
  let remoteProbe = $state<{
    url: string;
    reachable: boolean;
  }>({
    url: "",
    reachable: false
  });

  const cloneUrlValid = $derived(isCloneUrl(cloneUrl));
  const remoteSettled = $derived(cloneUrlValid && remoteProbe.url === cloneUrl.trim());
  const remoteReachable = $derived(remoteSettled && remoteProbe.reachable);
  const cloneName = $derived.by(() => {
    if (typedCloneName !== null) {
      return typedCloneName;
    }

    if (!remoteReachable) {
      return "";
    }

    return repositoryFolderName(cloneUrl);
  });
  const cloneNameValid = $derived(isProjectName(cloneName));
  const remoteChecking = $derived(cloneUrlValid && !remoteSettled);
  const remoteUnreachable = $derived(remoteSettled && !remoteProbe.reachable);
  // An SSH-style URL with no key on disk can't authenticate - offer HTTPS
  // credentials instead (the backend rewrites the URL for the clone).
  const isCredentialsRequired = $derived(cloneUrlValid && isSshCloneUrl(cloneUrl) && !hasSshKey);
  const credentialsMissing = $derived(
    isCredentialsRequired
    && !(isGitUsername(cloneUsername) && isGitSecret(clonePassword))
  );
  const cloneDisabled = $derived(
    !cloneUrlValid || !createIn || !cloneNameValid || credentialsMissing || isCloning
  );
  const submitLabel = $derived.by(() => {
    if (isCloning) {
      return "Cloning…";
    }

    return "Clone";
  });

  // Debounced live probe: does the typed repository exist, and can this
  // machine's auth see it? An answer, not a guess - the same philosophy as the
  // add-root path probe, pointed at the network. A probe that fails reads as
  // unreachable.
  $effect(() => {
    const url = cloneUrl.trim();
    if (!isCloneUrl(url)) {
      remoteProbe = {
        url: "",
        reachable: false
      };
      return;
    }

    return probeWhenQuiet({
      probe: () => sendMessage(Command.VCS_PROBE_REMOTE, { url }),
      fallback: false,
      delayMilliseconds: REMOTE_PROBE_DEBOUNCE_MILLISECONDS,
      onSettled(reachable) {
        remoteProbe = {
          url,
          reachable
        };
      }
    });
  });
</script>

<form
  class="panel"
  onsubmit={async e => {
    e.preventDefault();

    if (cloneDisabled) {
      return;
    }

    isCloning = true;
    cloneError = "";
    cloneError = await cloneRepository({
      rawUrl: cloneUrl,
      rawName: cloneName,
      root: createIn,
      isCredentialsRequired,
      rawUsername: cloneUsername,
      rawPassword: clonePassword,
      onopen
    });
    isCloning = false;
  }}
>
  <CloneUrlField isChecking={remoteChecking} isUnreachable={remoteUnreachable} bind:url={cloneUrl} />

  <div class="new-project-field">
    <span id="clone-location-label" class="new-project-label">
      Clone into <span class="new-project-optional">- folder name auto-filled from the repo</span>
    </span>
    <div
      style:anchor-name="--new-project-root-menu-clone"
      class="new-project-location text-field-plate"
      aria-labelledby="clone-location-label"
      role="group"
    >
      <span class="new-project-location-icon" aria-hidden="true"><Icon name="folder" /></span>
      <RootSelect menuId="new-project-root-menu-clone" {onnewroot} {roots} bind:value={createIn} />
      <span class="new-project-separator" aria-hidden="true">\</span>
      <label class="visually-hidden" for="clone-name">Folder name</label>
      <input
        id="clone-name"
        class="new-project-name"
        autocomplete="off"
        placeholder="repo"
        spellcheck="false"
        bind:value={() => cloneName, typed => (typedCloneName = typed)}
      />
    </div>
  </div>

  {#if isCredentialsRequired}
    <CloneCredentials bind:username={cloneUsername} bind:password={clonePassword} />
  {/if}

  {#if cloneError}
    <output class="field-error">{cloneError}</output>
  {/if}

  <button class="go" disabled={cloneDisabled} type="submit">{submitLabel}</button>
</form>

<style>
  .new-project-optional {
    font-weight: 400;
    opacity: 0.75;
  }

  .new-project-location .new-project-separator {
    flex: none;
    color: var(--on-surface-variant);
    font-family: var(--font-monospace);
    font-size: 0.8125rem;
  }

  .new-project-name {
    /* Wide enough for its own "project-name" placeholder so the hint never
       clips yet shares the root's line; typing scrolls, and only a genuinely
       long root wraps the name below. */
    --new-project-name-min-inline-size: 12ch;

    flex: 1 1 var(--new-project-name-min-inline-size);
    min-inline-size: var(--new-project-name-min-inline-size);
    font-family: var(--font-monospace);
  }
</style>
