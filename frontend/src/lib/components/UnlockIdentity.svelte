<script lang="ts">
  import { forgetParkedRooms } from "$lib/room-location";
  import {
    unlock,
    unlockWithBiometrics,
    identityStore,
    startAutoLogin,
  } from "$lib/identity/identity.svelte";
  import { viewportHeight } from "$lib/actions/viewport-height";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import {
    Card,
    CardContent,
    CardDescription,
    CardFooter,
    CardHeader,
    CardTitle,
  } from "$lib/components/ui/card";
  import {
    saveRememberedPassword,
    loadRememberedPassword,
    clearRememberedPassword,
    resetTimerOnLogin,
    rememberPasswordLabel,
  } from "$lib/identity/remembered-password";
  import { wipeLocalDatabase, deleteWebAuthnRecord } from "$lib/storage";
  import { doorway } from "$lib/doorway.svelte";
  import FrescoBackdrop from "../../landing/FrescoBackdrop.svelte";
  import { releaseFlash } from "../../landing/handoff";

  let password = $state("");
  let remember = $state(false);
  // Set once the user starts typing, so a slow remembered-password lookup
  // can't clobber what they're entering.
  let userEdited = $state(false);
  let confirmSwitch = $state(false);
  let switching = $state(false);

  /**
   * Swap to another account. A device holds exactly one identity, so this
   * clears the local database and drops back to the setup screen where the
   * user can create, restore or sync one.
   */
  async function handleSwitchAccount() {
    switching = true;
    try {
      await clearRememberedPassword().catch(() => {});
      await deleteWebAuthnRecord().catch(() => {});
      await wipeLocalDatabase();
      forgetParkedRooms();
      window.location.reload();
    } catch (e) {
      switching = false;
      identityStore.error = e instanceof Error ? e.message : String(e);
    }
  }

  const DURATION_KEY = "awful_remember_duration";

  function getRememberDuration(): number {
    const stored = localStorage.getItem(DURATION_KEY);
    if (stored) return parseInt(stored, 10);
    return 15;
  }

  interface Props {
    onRecover?: () => void;
    /**
     * Set when unlocking is one option among others (/qc's guest-or-account
     * choice): offers a way back, and drops "use a different account", whose
     * erase of this device's account has no place on a page promising to
     * leave nothing behind.
     */
    onBack?: () => void;
  }
  let { onRecover, onBack }: Props = $props();

  // Not while an unlock's flash plays: the identity has already opened, and a
  // second unlock would flash the app again (doorway.svelte.ts).
  const canUnlock = $derived(
    password.length > 0 && !identityStore.loading && !doorway.closing
  );
  const canUseBiometrics = $derived(
    identityStore.hasWebAuthn && !identityStore.loading
  );

  $effect(() => {
    // Do not sign the user back in right after they asked to log out.
    if (identityStore.justLoggedOut) return;
    if (
      !identityStore.isUnlocked &&
      !identityStore.loading &&
      !identityStore.error
    ) {
      if (identityStore.hasWebAuthn) {
        // Clean up credentials saved by older builds. Password fallback stays
        // available, but must be typed explicitly when biometrics are enrolled.
        clearRememberedPassword().catch(() => {});
        return;
      }
      loadRememberedPassword().then((stored) => {
        if (!stored || userEdited || password) return;
        password = stored;
        remember = true;
        startAutoLogin(
          unlock(stored)
            .then(() => {
              if (resetTimerOnLogin()) {
                return saveRememberedPassword(stored, getRememberDuration());
              }
            })
            .catch(() => {})
        );
      }).catch(() => {
        // Storage may be unavailable; manual password entry remains usable.
      });
    }
  });

  // Unlocking is the landing page's touch: the hands close while the
  // password is checked, and the screen flashes white into the app if it
  // was right. Wrong, they let go and spring apart again. doorway holds this
  // screen up while that plays (doorway.svelte.ts).
  let backdrop = $state<FrescoBackdrop | null>(null);

  async function withTouch(opening: Promise<unknown>): Promise<void> {
    doorway.closing = true;
    const flashed = backdrop?.touchAndFlash(opening) ?? Promise.resolve(false);
    try {
      await opening;
    } finally {
      const white = await flashed.catch(() => false);
      doorway.closing = false;
      if (white) releaseFlash();
    }
  }

  async function handleUnlock() {
    if (doorway.closing) return;
    try {
      identityStore.justLoggedOut = false;
      await withTouch(unlock(password));
      if (remember && !identityStore.hasWebAuthn) {
        // getRememberDuration() may be -1 ("until logout") - a valid choice
        // that saveRememberedPassword now handles, not a reason to clear.
        await saveRememberedPassword(password, getRememberDuration());
      } else {
        await clearRememberedPassword();
      }
    } catch {
      password = "";
    }
  }

  async function handleBiometrics() {
    if (doorway.closing) return;
    try {
      identityStore.justLoggedOut = false;
      await withTouch(unlockWithBiometrics());
      await clearRememberedPassword();
    } catch {
      // error already in identityStore.error
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Enter" && canUnlock) handleUnlock();
  }
</script>

<!-- viewportHeight, not just a dvh class: every one of these screens centres a
     card with a text field in it, and dvh does not shrink when the software
     keyboard opens - so on a phone the field being typed into ended up under
     the keyboard. overflow-y-auto because the box is now exactly the visible
     height and a tall card has to be able to scroll inside it. -->
<div
  use:viewportHeight
  class="fresco-page relative min-h-dvh overflow-y-auto bg-background text-foreground flex items-start justify-center p-4 font-mono"
>
  <!-- Close, not touching: unlocking brings them together. -->
  <FrescoBackdrop pose="near" bind:this={backdrop} />
  <Card class="relative w-full max-w-sm bg-card border-border text-card-foreground">
    <CardHeader class="pb-4">
      <CardTitle class="display-title">Welcome back.</CardTitle>
      <CardDescription class="text-muted-foreground text-xs font-mono">
        Enter your password to unlock your identity
        {#if identityStore.keypair?.did}
          <span class="block mt-1 text-muted-foreground/60 truncate">
            {identityStore.keypair.did.slice(0, 24)}...
          </span>
        {/if}
      </CardDescription>
    </CardHeader>

    <CardContent class="flex flex-col gap-3">
      {#if canUseBiometrics}
        <Button
          onclick={handleBiometrics}
          disabled={identityStore.loading || doorway.closing}
          variant="outline"
          class="w-full font-mono border-dashed"
        >
          {identityStore.loading ? "Unlocking..." : "Use biometrics / device PIN"}
        </Button>
        <div class="flex items-center gap-2 text-muted-foreground/40">
          <div class="flex-1 h-px bg-border"></div>
          <span class="text-xs">or</span>
          <div class="flex-1 h-px bg-border"></div>
        </div>
      {/if}

      <label for="unlock-password" class="text-xs font-medium">Password</label>
      <Input
        id="unlock-password"
        type="password"
        bind:value={password}
        oninput={() => (userEdited = true)}
        onkeydown={onKeydown}
        placeholder="Password"
        autocomplete="current-password"
        aria-invalid={identityStore.error ? "true" : undefined}
        aria-describedby={identityStore.error ? "unlock-error" : undefined}
        autofocus={!canUseBiometrics}
        class="border-input font-mono focus-visible:ring-ring
          {identityStore.error
          ? 'border-destructive focus-visible:ring-destructive'
          : ''}"
      />

      {#if identityStore.error}
        <p id="unlock-error" role="alert" class="text-xs text-destructive font-mono">{identityStore.error}</p>
      {/if}

      <label
        class="flex items-center gap-2 text-xs text-muted-foreground font-mono cursor-pointer"
      >
        <input type="checkbox" bind:checked={remember} disabled={identityStore.hasWebAuthn} class="mt-0.5 w-4 h-4 rounded border-input bg-background accent-primary cursor-pointer" />
        {identityStore.hasWebAuthn ? "Staying signed in is unavailable while biometric unlock is on" : rememberPasswordLabel(getRememberDuration())}
      </label>
    </CardContent>

    <CardFooter class="flex flex-col gap-2">
      <Button
        onclick={handleUnlock}
        disabled={!canUnlock}
        class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono disabled:opacity-40"
      >
        {identityStore.loading ? "Unlocking..." : "Unlock"}
      </Button>
      {#if onRecover}
        <Button variant="outline" class="w-full font-mono" onclick={onRecover}>
          Restore from phrase
        </Button>
      {/if}

      {#if onBack}
        <Button variant="ghost" class="w-full font-mono text-xs" onclick={onBack}>
          Back
        </Button>
      {:else if !confirmSwitch}
        <button
          type="button"
          onclick={() => (confirmSwitch = true)}
          class="mt-1 text-xs text-muted-foreground hover:text-foreground font-mono transition-colors"
        >
          Use a different account
        </button>
      {:else}
        <div
          class="mt-1 w-full flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
        >
          <p
            class="text-xs font-mono text-muted-foreground leading-relaxed text-left"
          >
            Only one account lives on a device at a time. Switching erases this
            one from here: its messages, rooms and files go with it, and without
            the 12 word phrase it cannot be recovered.
          </p>
          <div class="flex gap-2">
            <Button
              variant="outline"
              class="flex-1 font-mono text-xs"
              onclick={() => (confirmSwitch = false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              class="flex-1 font-mono text-xs"
              disabled={switching}
              onclick={handleSwitchAccount}
            >
              {switching ? "Erasing..." : "Erase and switch"}
            </Button>
          </div>
        </div>
      {/if}
    </CardFooter>
  </Card>
</div>
