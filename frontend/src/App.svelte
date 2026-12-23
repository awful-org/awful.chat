<script lang="ts">
  import { identityStore, init } from "$lib/identity/identity.svelte";
  import Landing from "./Landing.svelte";
  import InstallPrompt from "$lib/components/InstallPrompt.svelte";
  import NotifyPrompt from "$lib/components/NotifyPrompt.svelte";
  import ReloadPrompt from "$lib/components/ReloadPrompt.svelte";
  import { notifyState } from "$lib/notify.svelte";
  import { ensurePushSubscription } from "$lib/push.svelte";
  import { applyRouteMeta } from "$lib/page-meta";
  import { setPageTranslatable } from "$lib/page-translation";
  import { playBootSound } from "$lib/boot-sound";
  import { releaseFlash } from "./landing/handoff";
  import { doorway } from "$lib/doorway.svelte";
  import { releasePrerendered } from "./landing/prerendered";
  // The app, its setup and unlock screens, /qs and /qc are chunks of their
  // own, so the landing page paints from a small entry; and the routes are
  // pages.ts's, which main.ts preloads from before this mounts.
  import {
    loadPage,
    prefetchPage,
    routeFor,
    type LazyPage,
    type Route,
  } from "./pages";

  // From the address, not "landing" until the first effect corrects it: the
  // landing page would mount for a moment on every app address (and start
  // loading its artwork), and the flash from the landing page would be let go
  // before the screen it is covering for had loaded. The config is read and a
  // room link is already out of the address before this component mounts.
  let currentRoute = $state<Route>(routeFor(window.location.pathname));

  /**
   * Whether the app keeps the screen while locked. Until the first unlock of
   * this page the app's address shows the gate, the setup and unlock screens
   * in a chunk of their own (IdentityGate), and AppView loads only after it:
   * it is about 2 MB, and an invite link's first visit waited for all of it
   * before showing a form that needs none of it. From the first unlock on,
   * AppView keeps the screen and shows its own lock screen, as it always
   * did: the unlock comes back to the room that was open.
   */
  let appOpened = $state(false);

  // The first identity check has finished. /qc asks once, as it mounts,
  // whether this device has an account, so it must not mount before then.
  let booted = $state(false);
  $effect(() => {
    if (!identityStore.initializing) booted = true;
  });
  $effect(() => {
    // Not while the unlock screen's flash plays (doorway.svelte.ts).
    if (currentRoute === "app" && identityStore.isUnlocked && !doorway.closing) appOpened = true;
  });
  const gateShown = $derived(
    currentRoute === "app" &&
      !identityStore.initializing &&
      (!identityStore.isUnlocked || doorway.closing) &&
      !appOpened
  );

  // While the gate waits for a password, fetch the app behind it - once the
  // gate is in, so its own download never shares the line with the app's.
  $effect(() => {
    if (!gateShown) return;
    loadPage("gate").then(
      () => prefetchPage("app"),
      () => {}
    );
  });

  $effect(() => {
    init();
  });

  // Arrived from the landing page under its flash (main.ts): fade the white
  // once the first screen is in, or once it could not load, so the white
  // never stays up on its own.
  $effect(() => {
    if (identityStore.initializing) return;
    if (currentRoute === "landing") return releaseFlash();
    // Only / is ever pre-rendered, and it is the landing page, which swaps
    // itself in. Any other screen still must not sit behind the copy.
    releasePrerendered();
    const page: LazyPage =
      currentRoute === "app" ? (gateShown ? "gate" : "app") : currentRoute;
    loadPage(page).then(releaseFlash, releaseFlash);
  });

  // Once for each load of the app, locked or not; not on the landing page or
  // the quick ones.
  let bootSoundDone = false;
  $effect(() => {
    if (currentRoute !== "app" || bootSoundDone) return;
    bootSoundDone = true;
    playBootSound();
  });

  // Push, once there is an identity to be pushed to. Reads the permission so
  // that allowing notifications in the browser's own site settings subscribes
  // this device without a reload.
  $effect(() => {
    if (!identityStore.isUnlocked) return;
    // Never on a quick page. A guest's identity dies with the tab and would
    // leave a device mailbox on the relay for an identity that no longer
    // exists; and an account unlocked to take a quick call did not ask to
    // re-register push from here. The ROUTE decides, not the storage scope,
    // which on /qc only moves once the person has chosen who to be.
    if (currentRoute === "qs" || currentRoute === "qc") return;
    void notifyState.permission;
    void ensurePushSubscription();
  });

  $effect(() => {
    if (identityStore.initializing) return;

    // An incoming room link already left the address (main.ts).
    currentRoute = routeFor(window.location.pathname);
    // /qs and /qc are the only routes worth finding from a search, so they
    // say who they are instead of canonicalising to the root - see page-meta.
    applyRouteMeta(currentRoute);
    setPageTranslatable(currentRoute);
  });

  function handlePopState() {
    if (identityStore.initializing) return;

    currentRoute = routeFor(window.location.pathname);
    applyRouteMeta(currentRoute);
    setPageTranslatable(currentRoute);
  }
</script>

<svelte:window onpopstate={handlePopState} />

<!--
  Above the route switch, and outside the initializing branch, on purpose.
  These three used to live inside AppView, which means the landing page and
  the locked app had no service worker (so the browser would not offer to
  install the site anybody arrives at) and never asked for notifications.
  ReloadPrompt registers the worker; both prompts are self-limiting, so the
  copies AppView still renders are inert.
-->
<ReloadPrompt />
<!-- Not on /qs or /qc: people come to those for one transfer or one call. -->
<InstallPrompt quiet={currentRoute === "qs" || currentRoute === "qc"} />
<NotifyPrompt />

{#snippet waiting()}
  <div class="min-h-screen bg-background flex items-center justify-center">
    <div class="w-2 h-2 rounded-full bg-muted-foreground animate-pulse"></div>
  </div>
{/snippet}

<!--
  A page that is not in the startup bundle: the same pulse while its chunk
  arrives, and a way out if it never does (offline on a first visit, say).
-->
{#snippet lazyPage(page: LazyPage)}
  {#await loadPage(page)}
    {@render waiting()}
  {:then Page}
    <Page />
  {:catch}
    <div
      class="min-h-screen bg-background flex flex-col items-center justify-center gap-3 p-4 text-center"
    >
      <p class="font-mono text-xs text-muted-foreground">
        Awful.chat could not load. Check your connection and try again.
      </p>
      <button
        type="button"
        class="font-mono text-xs text-foreground underline"
        onclick={() => window.location.reload()}>Try again</button
      >
    </div>
  {/await}
{/snippet}

<!--
  /qc before the spinner: its "use my account" unlock can auto-login with a
  remembered password, and that raises `initializing` too. Swapping the page
  for the spinner destroyed it mid-unlock; the remount then read the tab's
  session as a guest's and called under a throwaway identity instead. Only
  once boot has finished, though: before it, the page would find no account.

  The landing page before the spinner too. It needs no identity, and on a
  first visit the server sent it already rendered: waiting for the identity
  check left that copy up, with a blank picture and a Start link that did
  nothing special, for as long as the check took.
-->
{#if currentRoute === "qc" && booted}
  {@render lazyPage("qc")}
{:else if currentRoute === "landing"}
  <Landing />
{:else if identityStore.initializing}
  {@render waiting()}
{:else if currentRoute === "qs"}
  {@render lazyPage("qs")}
{:else if gateShown}
  {@render lazyPage("gate")}
{:else}
  {@render lazyPage("app")}
{/if}
