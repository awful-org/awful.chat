<script lang="ts">
  import GifImage from "./GifImage.svelte";
  import { mediaPrefs } from "$lib/media-prefs.svelte";
  import { heldAnotherAccount, restore, identityStore } from "$lib/identity/identity.svelte";
  import { createIdentity } from "$lib/identity/identity";
  import { viewportHeight } from "$lib/actions/viewport-height";
  import { forgetParkedRooms } from "$lib/room-location";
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
  import AvatarPickerDialog from "$lib/components/AvatarPickerDialog.svelte";
  import { profileStore, loadProfile, saveName } from "$lib/profile.svelte";
  import type { KeypairRecord } from "$lib/identity/identity";
  import { enroll } from "$lib/identity/identity.svelte";
  import { ArrowLeft, Smartphone, Info, Upload, UserPlus, KeyRound } from "@lucide/svelte";
  // From the backup's own modules: sync.svelte.ts re-exports them, but brings
  // the whole transport with it, and this screen is the first an invite link
  // shows - before the app is even downloaded (IdentityGate.svelte).
  import { readBackupFile, applyBackup } from "$lib/transport/backup-restore";
  import {
    summarizeBackup,
    decryptBackup,
    type BackupFile,
    type BackupSummary,
    type EncryptedBackupFile,
  } from "$lib/transport/backup";
  import { saveRememberedPassword, rememberPasswordLabel } from "$lib/identity/remembered-password";
  import { requestPersistentStorage } from "$lib/storage";
  import type DeviceSyncDialog from "$lib/components/DeviceSyncDialog.svelte";
  import QuirksNotice from "$lib/components/QuirksNotice.svelte";
  import "../../landing/fonts.css";
  import type { Fresco, FrescoArt } from "../../landing/fresco";
  import { onMount, untrack } from "svelte";
  import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
  } from "$lib/components/ui/dialog";

  type Step =
    | "entry"
    | "create-password"
    | "mnemonic"
    | "profile"
    | "biometric"
    | "restore"
    | "restore-backup";

  interface Props {
    initialStep?: Step;
    onCancelToUnlock?: () => void;
  }

  let { initialStep = "entry", onCancelToUnlock }: Props = $props();

  let step = $state<Step>("entry");
  let _stepInitialized = $state(false);

  let password = $state("");
  let passwordConfirm = $state("");
  let mnemonic = $state<string | null>(null);
  let pendingKeypair = $state<KeypairRecord | null>(null);
  let mnemonicConfirmed = $state(false);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let avatarDialogOpen = $state(false);

  let restoreMnemonic = $state("");
  let restorePassword = $state("");
  let restorePasswordConfirm = $state("");

  let syncDialogOpen = $state(false);
  // Loaded the first time it opens, not with the screen: it brings the
  // transport with it (the identity arrives over the relay).
  let SyncDialog = $state.raw<typeof DeviceSyncDialog | null>(null);
  let syncLoadFailed = $state(false);
  $effect(() => {
    if (!syncDialogOpen || untrack(() => SyncDialog)) return;
    syncLoadFailed = false;
    import("$lib/components/DeviceSyncDialog.svelte").then(
      (module) => (SyncDialog = module.default),
      (err) => {
        // Closed again. The first failure in a minute reloads the page before
        // it gets here (main.ts takes a chunk that will not load for a stale
        // deploy); a second one is said under what was clicked, which
        // otherwise did nothing anyone could see. As a reload, not a retry:
        // the browser keeps a failed import for the life of the page, and
        // asks the network for it again only after a reload.
        console.error("[setup] device sync could not load", err);
        syncLoadFailed = true;
        syncDialogOpen = false;
      }
    );
  });
  // Said on the screen it was asked from, and gone with it.
  $effect(() => {
    void step;
    syncLoadFailed = false;
  });

  // Restore from a backup FILE, which the setup screen never offered before:
  // import lived only in Settings, and Settings needs an unlocked identity -
  // so the one situation a backup exists for (this device is empty, or the
  // phrase is gone) was the one situation it could not be used in.
  // $state.raw, NOT $state. Plain $state deep-proxies the object, and a Proxy
  // is not structured-cloneable - passing it to applyBackup died inside
  // IndexedDB with "could not be cloned", so restoring from a file failed at
  // the last step. Nothing here ever mutates the parsed backup in place; it is
  // assigned whole and read once, which is exactly what raw state is for.
  let backupFile = $state.raw<BackupFile | null>(null);
  let backupSummary = $state<BackupSummary | null>(null);
  let backupError = $state<string | null>(null);
  let backupBusy = $state(false);
  // An encrypted backup (the current format) gives up nothing, summary
  // included, until its passphrase arrives. Raw state for the same reason as
  // backupFile above.
  let backupEnvelope = $state.raw<EncryptedBackupFile | null>(null);
  let backupPassphrase = $state("");
  // The account password inside the file. Asked BEFORE the import, because
  // unlocking the identity first is what arms at-rest encryption, so the
  // restored rows are sealed as they are written instead of landing
  // plaintext and being swept later.
  let backupPassword = $state("");

  // globalThis.File: the lucide File icon shadows the DOM type elsewhere in
  // the app, so this file follows the same convention.
  async function readBackup(file: globalThis.File) {
    backupError = null;
    backupBusy = true;
    try {
      const parsed = await readBackupFile(file);
      if (parsed.encrypted) {
        backupEnvelope = parsed.envelope;
        return;
      }
      acceptBackup(parsed.backup);
    } catch (e) {
      backupError = e instanceof Error ? e.message : String(e);
      backupFile = null;
      backupSummary = null;
      backupEnvelope = null;
    } finally {
      backupBusy = false;
    }
  }

  function acceptBackup(data: BackupFile) {
    if (!data.identity) {
      // "add" mode merges into an existing identity; there is none here, so
      // a backup without one cannot start this device.
      throw new Error(
        "This backup has no identity in it, so it cannot restore an account. Use a backup taken with 'include identity', or restore from your recovery phrase."
      );
    }
    backupFile = data;
    backupSummary = summarizeBackup(data);
  }

  async function handleUnlockBackup() {
    if (!backupEnvelope) return;
    backupError = null;
    backupBusy = true;
    try {
      acceptBackup(await decryptBackup(backupEnvelope, backupPassphrase));
      backupEnvelope = null;
      backupPassphrase = "";
    } catch (e) {
      backupError = e instanceof Error ? e.message : String(e);
    } finally {
      backupBusy = false;
    }
  }

  // A backup the OS handed us (manifest file_handlers, .awfulbackup) parks in
  // launch-file.ts. Only Settings consumed it, and Settings needs an unlocked
  // identity - so double-clicking a backup on a device with no account opened
  // the app and then did nothing with the file. Jump straight to this step.
  $effect(() => {
    if (step !== "entry" && step !== "restore-backup") return;
    void import("$lib/launch-file").then(
      ({ initLaunchQueue, takePendingBackupFile }) => {
        const take = () => {
          const file = takePendingBackupFile();
          if (!file) return;
          step = "restore-backup";
          void readBackup(file);
        };
        // AppView registers the consumer too, but it only mounts AFTER an
        // unlock - on a device with no account nothing was listening, so the
        // OS handed over a file that went nowhere.
        initLaunchQueue(take);
        take();
      }
    );
  });

  async function handleBackupPicked(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ""; // let the same file be picked again after a cancel
    if (!file) return;
    await readBackup(file);
  }

  async function handleApplyBackup() {
    if (!backupFile) return;
    backupError = null;
    backupBusy = true;
    try {
      // "replace" adopts the identity stored in the file. The password is
      // typed before the import so the identity unlocks first and the rows
      // land sealed; the reload then boots straight into the unlock screen.
      await applyBackup(backupFile, "replace", {
        requestPassword: async (retry) => (retry ? null : backupPassword),
      });
      window.location.reload();
    } catch (e) {
      backupError = e instanceof Error ? e.message : String(e);
      backupBusy = false;
    }
  }

  // "How this app works": the whole list, on request. The four lines that
  // matter first are on the first screen itself.
  let quirksOpen = $state(false);
  let quirksCloseEl = $state<HTMLElement | null>(null);

  function openQuirks(): void {
    quirksOpen = true;
  }

  // The first screen's backdrop: the landing page's fresco, the fingers
  // touching. Start Chatting ends in a flash of white from that touch, and the
  // white fades out onto this. Only on a first run: someone who forgot their
  // password is sent here at "restore", and gets the plain screen.
  const firstRun = untrack(() => initialStep === "entry");
  let artBox = $state<HTMLDivElement | null>(null);
  let artCv = $state<HTMLCanvasElement | null>(null);
  let artOv = $state<HTMLCanvasElement | null>(null);
  let artReady = $state(false);

  onMount(() => {
    if (!firstRun) return;
    let gone = false;
    let fresco: Fresco | null = null;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Chunks of their own: an invite link shows this screen before the app
    // has downloaded, and the picture should not hold that up.
    Promise.all([
      import("../../landing/fresco"),
      import("../../landing/handoff"),
      import("../../landing/assets/art.json"),
    ]).then(
      ([{ createFresco }, { animate, ease }, art]) => {
        if (gone || !artBox || !artCv || !artOv) return;
        fresco = createFresco({
          box: artBox,
          cv: artCv,
          ov: artOv,
          art: art.default as unknown as FrescoArt,
          reduced,
          still: true,
        });
        artReady = true;
        // The light at the touch dies down to an ember.
        if (reduced) fresco.setGlow(0.3);
        else void animate(1600, (t) => fresco?.setGlow(1 - 0.7 * ease(t)));
      },
      (e) => console.warn("[identity] the first screen's picture could not load", e)
    );
    return () => {
      gone = true;
      fresco?.destroy();
    };
  });

  let createdPassword = $state(""); // hold password through steps for enrollment
  let biometricLoading = $state(false);
  let biometricError = $state<string | null>(null);
  let remember = $state(false);

  const DURATION_KEY = "awful_remember_duration";

  function getRememberDuration(): number {
    const stored = localStorage.getItem(DURATION_KEY);
    if (stored) return parseInt(stored, 10);
    return 15;
  }
  // Same option, same words on create, restore and unlock.
  const rememberLabel = rememberPasswordLabel(getRememberDuration());

  const passwordMismatch = $derived(
    passwordConfirm.length > 0 && password !== passwordConfirm
  );
  const canCreate = $derived(
    password.length >= 8 && password === passwordConfirm && !loading
  );

  const restorePasswordMismatch = $derived(
    restorePasswordConfirm.length > 0 &&
      restorePassword !== restorePasswordConfirm
  );
  const canRestore = $derived(
    restoreMnemonic.trim().split(/\s+/).length === 12 &&
      restorePassword.length >= 8 &&
      restorePassword === restorePasswordConfirm &&
      !identityStore.loading
  );

  const mnemonicWords = $derived(mnemonic ? mnemonic.split(" ") : []);

  async function handleCreate() {
    loading = true;
    error = null;
    try {
      const result = await createIdentity(password);
      mnemonic = result.mnemonic;
      pendingKeypair = result.keypair;
      createdPassword = password; // keep for biometric enrollment
      password = "";
      passwordConfirm = "";
      step = "mnemonic";
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
    }
  }

  function handleConfirmed() {
    if (!pendingKeypair || !mnemonicConfirmed) return;
    step = "profile";
  }

  async function handleFinish() {
    // The profile row is keyed by did, and identityStore.did is not set until
    // finalizeSession(), so pass it explicitly - otherwise the row lands under
    // an empty key and the name looks like it was never saved.
    await saveName(profileStore.nickname, pendingKeypair?.did).catch(() => {});
    if (
      identityStore.webAuthnCapabilities?.supported &&
      identityStore.webAuthnCapabilities?.canEnroll
    ) {
      step = "biometric";
    } else {
      finalizeSession();
    }
  }

  async function finalizeSession() {
    if (!pendingKeypair) return;
    const reload = heldAnotherAccount(pendingKeypair.did);
    // New identity: nothing is stored anywhere else, so ask for persistence.
    requestPersistentStorage().catch(() => {});
    if (!reload) {
      identityStore.isUnlocked = true;
      identityStore.did = pendingKeypair.did;
      identityStore.publicKey = pendingKeypair.publicKey;
      identityStore.keypair = pendingKeypair;
      identityStore.error = null;
    }
    if (remember && !identityStore.hasWebAuthn) {
      await saveRememberedPassword(createdPassword, getRememberDuration());
    }
    if (reload) leaveLastAccount();
    createdPassword = "";
    mnemonic = null;
  }

  /**
   * This page had another account open before it was locked. It starts over:
   * what it read is in memory, and the place it was at, or an invitation it
   * was joining, is that account's.
   */
  function leaveLastAccount() {
    forgetParkedRooms();
    history.replaceState({}, "", "/app");
    window.location.reload();
  }

  async function handleRestore() {
    try {
      const reload = await restore(restoreMnemonic.trim(), restorePassword);
      const remembered = remember ? saveRememberedPassword(restorePassword, getRememberDuration()) : undefined;
      if (!reload) return void (await remembered);
      await remembered?.catch(() => {}); // The unlock screen asks for it then.
      leaveLastAccount();
    } catch { /* restore exposes the error beside the preserved fields */ }
  }

  function copyMnemonic() {
    if (mnemonic) navigator.clipboard.writeText(mnemonic);
  }

  $effect(() => {
    if (step === "profile") loadProfile();
  });

  const profileInitial = $derived(
    (profileStore.nickname || "?").charAt(0).toUpperCase()
  );

  $effect(() => {
    if (_stepInitialized) return;
    step = initialStep;
    _stepInitialized = true;
  });
</script>

{#snippet syncLoadError()}
  {#if syncLoadFailed}
    <p role="alert" class="text-xs text-destructive font-mono">
      Couldn't load device sync. Check your connection and reload the page.
    </p>
  {/if}
{/snippet}

<!-- viewportHeight, not just a dvh class: every one of these screens centres a
     card with a text field in it, and dvh does not shrink when the software
     keyboard opens - so on a phone the field being typed into ended up under
     the keyboard. overflow-y-auto because the box is now exactly the visible
     height and a tall card has to be able to scroll inside it. -->
<div
  use:viewportHeight
  class="relative min-h-dvh overflow-y-auto bg-background text-foreground flex justify-center p-4 font-mono {firstRun
    ? 'items-start first-run'
    : 'items-center'}"
>
  {#if firstRun}
    <div class="first-run-art" class:ready={artReady} bind:this={artBox} aria-hidden="true">
      <canvas bind:this={artCv}></canvas>
      <canvas bind:this={artOv}></canvas>
    </div>
  {/if}
  {#if step === "entry"}
    <Card class="relative w-full max-w-md sm:max-w-xl bg-card border-border text-card-foreground gap-5">
      <CardHeader class="gap-2">
        <CardTitle class="first-run-title">You don't exist here yet.</CardTitle>
        <CardDescription class="text-muted-foreground text-xs font-mono leading-relaxed">
          Your identity is made on this device. No email, no phone number.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <!-- The one trust decision, before anything is made. -->
        <QuirksNotice brief to={1} />
      </CardContent>
      <CardFooter class="flex flex-col gap-2">
        <Button
          onclick={() => (step = "create-password")}
          class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono"
        >
          <UserPlus class="size-4" />
          Create new identity
        </Button>
        <p class="mt-2 self-start text-xs text-muted-foreground">Already have one?</p>
        <div class="grid w-full grid-cols-3 gap-2">
          <Button
            onclick={() => (step = "restore")}
            variant="outline"
            size="sm"
            aria-label="Restore from recovery phrase"
            class="h-auto flex-col gap-1 py-2 font-mono text-xs"
          >
            <KeyRound class="size-4" />
            Phrase
          </Button>
          <Button
            onclick={() => {
              backupError = null;
              backupFile = null;
              backupSummary = null;
              step = "restore-backup";
            }}
            variant="outline"
            size="sm"
            aria-label="Restore from backup file"
            class="h-auto flex-col gap-1 py-2 font-mono text-xs"
          >
            <Upload class="size-4" />
            Backup file
          </Button>
          <Button
            onclick={() => {
              syncDialogOpen = true;
            }}
            variant="outline"
            size="sm"
            aria-label="Sync from another device"
            class="h-auto flex-col gap-1 py-2 font-mono text-xs"
          >
            <Smartphone class="size-4" />
            Other device
          </Button>
        </div>
        {@render syncLoadError()}
        <div class="mt-3 w-full">
          <QuirksNotice brief from={1} />
        </div>
        <button
          type="button"
          onclick={openQuirks}
          class="mt-1 inline-flex items-center gap-1.5 text-xs leading-none text-muted-foreground hover:text-foreground font-mono transition-colors"
        >
          <Info class="size-3.5 shrink-0" />
          <span class="leading-none">How this app works</span>
        </button>
      </CardFooter>
    </Card>
  {:else if step === "create-password"}
    <Card class="w-full max-w-sm bg-card border-border text-card-foreground">
      <CardHeader class="pb-4">
        <button
          onclick={() => {
            step = "entry";
            password = "";
            passwordConfirm = "";
          }}
          class="text-muted-foreground hover:text-foreground font-mono mb-2 text-left transition-colors"
        >
          <ArrowLeft class="size-4" />
        </button>
        <CardTitle class="text-lg font-mono font-semibold">
          Choose a password
        </CardTitle>
        <CardDescription class="text-muted-foreground text-xs font-mono">
          It encrypts your recovery phrase on this device.
        </CardDescription>
      </CardHeader>
      <CardContent class="flex flex-col gap-3">
        <label for="create-password" class="text-xs font-medium">Password</label>
        <Input
          id="create-password" autocomplete="new-password" aria-describedby="create-password-help"
          type="password"
          bind:value={password}
          placeholder="password"
          onkeydown={(e) => {
            if (e.key === "Enter" && canCreate) handleCreate();
          }}
          class="border-input font-mono focus-visible:ring-ring"
        />
        <div class="flex flex-col gap-1">
          <label for="create-password-confirm" class="text-xs font-medium">Confirm password</label>
          <Input
            id="create-password-confirm" autocomplete="new-password" aria-invalid={passwordMismatch} aria-describedby={passwordMismatch ? "create-password-mismatch" : undefined}
            type="password"
            bind:value={passwordConfirm}
            placeholder="confirm password"
            onkeydown={(e) => {
              if (e.key === "Enter" && canCreate) handleCreate();
            }}
            class="border-input font-mono focus-visible:ring-ring
						{passwordMismatch ? 'border-destructive focus-visible:ring-destructive' : ''}"
          />
          {#if passwordMismatch}
            <p id="create-password-mismatch" role="alert" class="text-xs text-destructive font-mono">
              Passwords do not match
            </p>
          {/if}
        </div>
        <p id="create-password-help" class="text-xs text-muted-foreground">At least 8 characters.</p>
        {#if error}
          <p role="alert" class="text-xs text-destructive font-mono">{error}</p>
        {/if}

        <label
          class="flex items-center gap-2 text-xs text-muted-foreground font-mono cursor-pointer"
        >
          <input
            type="checkbox"
            bind:checked={remember}
            class="mt-0.5 w-4 h-4 rounded border-input bg-background accent-primary cursor-pointer"
          />
          {rememberLabel}
        </label>
      </CardContent>
      <CardFooter>
        <Button
          onclick={handleCreate}
          disabled={!canCreate}
          class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono disabled:opacity-40"
        >
          {loading ? "Creating..." : "Create identity"}
        </Button>
      </CardFooter>
    </Card>
  {:else if step === "mnemonic"}
    <Card class="w-full max-w-md bg-card border-border text-card-foreground">
      <CardHeader class="pb-4">
        <CardTitle class="text-lg font-mono font-semibold">
          Write down your recovery phrase
        </CardTitle>
        <CardDescription class="text-muted-foreground text-xs font-mono">
          These 12 words are the only way to recover your identity. Store them
          somewhere safe: they will not be shown again.
        </CardDescription>
      </CardHeader>
      <CardContent class="flex flex-col gap-4">
        <!-- Two columns on a phone: the longest words ("dinosaur") overflow a
             third of a narrow card. -->
        <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {#each mnemonicWords as word, i}
            <div
              class="flex min-w-0 items-center gap-1.5 bg-background border border-border rounded px-2 py-1.5"
            >
              <span
                class="text-muted-foreground text-xs w-4 text-right shrink-0"
                >{i + 1}</span
              >
              <span class="text-foreground text-sm font-mono">{word}</span>
            </div>
          {/each}
        </div>

        <Button
          onclick={copyMnemonic}
          variant="outline"
          size="sm"
          class="font-mono text-xs"
        >
          Copy to clipboard
        </Button>

        <label class="flex items-start gap-2.5 cursor-pointer group">
          <input
            type="checkbox"
            bind:checked={mnemonicConfirmed}
            class="mt-0.5 w-4 h-4 rounded border-input bg-background accent-primary cursor-pointer"
          />
          <span
            class="text-xs text-muted-foreground group-hover:text-foreground transition-colors font-mono leading-relaxed"
          >
            I have written down my recovery phrase and stored it safely
          </span>
        </label>
      </CardContent>
      <CardFooter>
        <Button
          onclick={handleConfirmed}
          disabled={!mnemonicConfirmed}
          class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono disabled:opacity-40"
        >
          I'm ready
        </Button>
      </CardFooter>
    </Card>
  {:else if step === "profile"}
    <Card class="w-full max-w-sm bg-card border-border text-card-foreground">
      <CardHeader class="pb-4">
        <CardTitle class="text-lg font-mono font-semibold">
          Set your profile
        </CardTitle>
        <CardDescription class="text-muted-foreground text-xs font-mono">
          Optional. You can change it any time from the sidebar.
        </CardDescription>
      </CardHeader>
      <CardContent class="flex flex-col items-center gap-4">
        <button
          type="button"
          onclick={() => {
            avatarDialogOpen = true;
          }}
          aria-label="Pick profile picture"
          class="relative group flex size-24 items-center justify-center rounded-full overflow-hidden bg-primary/20 ring-2 ring-border hover:ring-primary/60 transition-all cursor-pointer focus:outline-none focus:ring-primary"
        >
          {#if profileStore.avatarUrl}
            <GifImage
              src={profileStore.avatarUrl}
              alt="Avatar preview"
              class="size-full object-cover"
              animate={mediaPrefs.gifAutoplay ? true : "hover"}
            />
          {:else}
            <span
              class="initial text-3xl font-semibold text-primary font-mono select-none"
              >{profileInitial}</span
            >
          {/if}
          <div
            class="absolute inset-0 rounded-full flex items-center justify-center bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity"
          >
            <span class="text-white text-xs font-mono">Change</span>
          </div>
        </button>
        <p class="text-xs text-muted-foreground font-mono text-center">
          Click to upload, pick a GIF, or enter an image URL
        </p>
        <label for="setup-display-name" class="text-xs font-medium">Display name</label>
        <!-- autocomplete off: the browser keeps what it saves from a field,
             where wiping this app's data does not reach. -->
        <Input
          id="setup-display-name" autocomplete="off"
          value={profileStore.nickname}
          oninput={(e) => {
            profileStore.nickname = (e.target as HTMLInputElement).value;
          }}
          onkeydown={(e) => {
            if (e.key === "Enter") handleFinish();
          }}
          placeholder="Your display name"
          class="border-input text-foreground placeholder:text-muted-foreground font-mono text-center focus-visible:ring-ring"
        />
      </CardContent>
      <CardFooter>
        <Button
          onclick={handleFinish}
          class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono"
        >
          {profileStore.nickname.trim() || profileStore.avatarUrl
            ? "Done"
            : "Skip for now"}
        </Button>
      </CardFooter>
    </Card>
    <AvatarPickerDialog
      open={avatarDialogOpen}
      onClose={() => {
        avatarDialogOpen = false;
      }}
    />
  {:else if step === "biometric"}
    <Card class="w-full max-w-sm bg-card border-border text-card-foreground">
      <CardHeader class="pb-4">
        <CardTitle class="text-lg font-mono font-semibold">
          Enable biometric unlock?
        </CardTitle>
        <CardDescription class="text-muted-foreground text-xs font-mono">
          Use your device fingerprint, face, or PIN to unlock without typing
          your password. You can enable this later in Settings.
          Enabling it turns off remembered-password access; password fallback must be typed.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {#if biometricError}
          <p class="text-xs text-destructive font-mono">{biometricError}</p>
        {/if}
      </CardContent>
      <CardFooter class="flex flex-col gap-2">
        <Button
          class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono"
          disabled={biometricLoading}
          onclick={async () => {
            biometricError = null;
            biometricLoading = true;
            try {
              await enroll(createdPassword);
              await finalizeSession();
            } catch (e) {
              biometricError = e instanceof Error ? e.message : String(e);
              biometricLoading = false;
            }
          }}
        >
          {biometricLoading ? "Waiting for device..." : "Enable biometric unlock"}
        </Button>
        <Button
          variant="outline"
          class="w-full font-mono"
          onclick={finalizeSession}
        >
          Skip for now
        </Button>
      </CardFooter>
    </Card>
  {:else if step === "restore-backup"}
    <Card class="w-full max-w-sm bg-card border-border text-card-foreground">
      <CardHeader class="pb-4">
        <button
          onclick={() => {
            step = "entry";
            backupFile = null;
            backupSummary = null;
            backupError = null;
            backupEnvelope = null;
            backupPassphrase = "";
            backupPassword = "";
          }}
          class="text-muted-foreground hover:text-foreground font-mono mb-2 text-left transition-colors"
        >
          <ArrowLeft class="size-4" />
        </button>
        <CardTitle class="text-lg font-mono font-semibold">
          Restore from backup
        </CardTitle>
        <CardDescription class="text-muted-foreground text-xs font-mono">
          Bring back an account and its history from a backup file
        </CardDescription>
        <p class="text-muted-foreground text-xs font-mono leading-relaxed mt-2">
          Unlike a recovery phrase, this restores your rooms and messages too.
          You need the password that was in use when the backup was taken, and
          the passphrase the file itself was encrypted with.
        </p>
      </CardHeader>
      <CardContent class="flex flex-col gap-3">
        {#if backupEnvelope}
          <p class="text-muted-foreground text-xs font-mono leading-relaxed">
            This backup file is encrypted. Type the passphrase chosen when it
            was exported.
          </p>
          <Input
            id="backup-passphrase" aria-label="Backup file passphrase" autocomplete="current-password"
            type="password"
            bind:value={backupPassphrase}
            placeholder="Backup file passphrase"
            class="border-input font-mono"
          />
        {:else if !backupSummary}
          <label
            class="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-input px-4 py-6 cursor-pointer hover:border-primary/60 hover:bg-muted/30 transition-colors"
          >
            <Upload class="size-5 text-muted-foreground" />
            <span class="text-xs font-mono text-muted-foreground">
              {backupBusy ? "Reading..." : "Choose a backup file"}
            </span>
            <input
              type="file"
              accept="application/json,.json,.awfulbackup"
              class="hidden"
              disabled={backupBusy}
              onchange={handleBackupPicked}
            />
          </label>
        {:else}
          <div
            class="flex flex-col gap-1 rounded-md border border-border/50 bg-muted/30 px-3 py-2 font-mono text-xs"
          >
            <span class="text-foreground">This backup contains</span>
            <span class="text-muted-foreground">
              {backupSummary.messages} messages, {backupSummary.rooms} rooms,
              {backupSummary.attachments} files
            </span>
            {#if backupSummary.exportedAt}
              <span class="text-muted-foreground">
                taken {new Date(backupSummary.exportedAt).toLocaleString()}
              </span>
            {/if}
            {#if backupSummary.did}
              <span class="text-muted-foreground break-all">
                {backupSummary.did.slice(0, 24)}...
              </span>
            {/if}
          </div>
          <p class="text-muted-foreground text-xs font-mono leading-relaxed">
            This device is empty, so nothing here is overwritten.
          </p>
          <Input
            id="backup-account-password" aria-label="Account password from backup" autocomplete="current-password"
            type="password"
            bind:value={backupPassword}
            placeholder="Account password from this backup"
            class="border-input font-mono"
          />
        {/if}
        {#if backupError}
          <p class="text-destructive text-xs font-mono leading-relaxed">
            {backupError}
          </p>
        {/if}
      </CardContent>
      <CardFooter class="flex flex-col gap-2 pt-0">
        {#if backupEnvelope}
          <Button
            onclick={handleUnlockBackup}
            disabled={!backupPassphrase || backupBusy}
            class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono"
          >
            {backupBusy ? "Opening..." : "Open this backup"}
          </Button>
        {:else}
          <Button
            onclick={handleApplyBackup}
            disabled={!backupFile || !backupPassword || backupBusy}
            class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono"
          >
            {backupBusy ? "Restoring..." : "Restore this backup"}
          </Button>
        {/if}
      </CardFooter>
    </Card>
  {:else if step === "restore"}
    <Card class="w-full max-w-sm bg-card border-border text-card-foreground">
      <CardHeader class="pb-4">
        <button
          onclick={() => {
            if (onCancelToUnlock) {
              onCancelToUnlock();
            } else {
              step = "entry";
              restoreMnemonic = "";
              restorePassword = "";
              restorePasswordConfirm = "";
            }
          }}
          class="text-muted-foreground hover:text-foreground font-mono mb-2 text-left transition-colors"
        >
          <ArrowLeft class="size-4" />
        </button>
        <CardTitle class="text-lg font-mono font-semibold">
          Restore identity
        </CardTitle>
        <CardDescription class="text-muted-foreground text-xs font-mono">
          Enter your 12-word recovery phrase and choose a new password
        </CardDescription>
        <p
          class="text-muted-foreground text-xs font-mono leading-relaxed mt-2"
        >
          This brings back who you are, not what you have. Your rooms and
          messages live only on the device that already has them, so this
          browser starts empty. To carry them over, use
          <button
            type="button"
            onclick={() => {
              syncDialogOpen = true;
            }}
            class="underline underline-offset-2 hover:text-foreground transition-colors"
            >sync from another device</button
          > on the device that has your history.
        </p>
        {@render syncLoadError()}
      </CardHeader>
      <CardContent class="flex flex-col gap-3">
        <label for="recovery-phrase" class="text-xs font-medium">Recovery phrase</label>
        <textarea
          id="recovery-phrase" autocomplete="off" autocapitalize="none" spellcheck={false}
          bind:value={restoreMnemonic}
          placeholder="word1 word2 word3 ..."
          rows={3}
          class="w-full bg-transparent dark:bg-input/30 border border-input rounded-md px-3 py-2 text-foreground placeholder:text-muted-foreground font-mono text-sm resize-none shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        ></textarea>
        <label for="restore-password" class="text-xs font-medium">New password</label>
        <Input
          id="restore-password" autocomplete="new-password"
          type="password"
          bind:value={restorePassword}
          placeholder="new password"
          onkeydown={(e) => {
            if (e.key === "Enter" && canRestore) handleRestore();
          }}
          class="border-input font-mono focus-visible:ring-ring"
        />
        <div class="flex flex-col gap-1">
          <label for="restore-password-confirm" class="text-xs font-medium">Confirm new password</label>
          <Input
            id="restore-password-confirm" autocomplete="new-password" aria-invalid={restorePasswordMismatch}
            type="password"
            bind:value={restorePasswordConfirm}
            placeholder="confirm password"
            onkeydown={(e) => {
              if (e.key === "Enter" && canRestore) handleRestore();
            }}
            class="border-input font-mono focus-visible:ring-ring
						{restorePasswordMismatch
              ? 'border-destructive focus-visible:ring-destructive'
              : ''}"
          />
          {#if restorePasswordMismatch}
            <p class="text-xs text-destructive font-mono">
              Passwords do not match
            </p>
          {/if}
        </div>
        {#if identityStore.error}
          <p class="text-xs text-destructive font-mono">
            {identityStore.error}
          </p>
        {/if}

        <label
          class="flex items-center gap-2 text-xs text-muted-foreground font-mono cursor-pointer"
        >
          <input
            type="checkbox"
            bind:checked={remember}
            class="mt-0.5 w-4 h-4 rounded border-input bg-background accent-primary cursor-pointer"
          />
          {rememberLabel}
        </label>
      </CardContent>
      <CardFooter>
        <Button
          onclick={handleRestore}
          disabled={!canRestore}
          class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono disabled:opacity-40"
        >
          {identityStore.loading ? "Restoring..." : "Restore identity"}
        </Button>
      </CardFooter>
    </Card>
  {/if}

  <Dialog bind:open={quirksOpen}>
    <DialogContent
      class="bg-card border-border text-card-foreground font-mono w-full sm:max-w-lg flex flex-col max-h-[85vh] p-0"
      closeClass="top-6"
      onOpenAutoFocus={(e) => {
        // The first focusable node is a link at the end of the notes, and
        // focusing it scrolls a phone's short list to the bottom. Start on
        // the answer instead; the notes stay at their top.
        e.preventDefault();
        quirksCloseEl?.focus({ preventScroll: true });
      }}
    >
      <DialogHeader class="px-5 pt-5 pb-3 border-b border-border shrink-0">
        <DialogTitle class="font-mono text-base font-semibold">
          How this app works
        </DialogTitle>
        <DialogDescription
          class="text-muted-foreground text-xs font-mono leading-relaxed"
        >
          Awful.chat is peer-to-peer: there are no accounts on a server and no
          copy of your data anywhere but your own devices. That buys you
          privacy, and it makes a few things behave differently from apps like
          WhatsApp or Discord.
        </DialogDescription>
      </DialogHeader>
      <div class="overflow-y-auto px-5 py-4 min-h-0">
        <QuirksNotice />
      </div>
      <DialogFooter class="px-5 pb-5 pt-3 border-t border-border shrink-0">
        <Button
          bind:ref={quirksCloseEl}
          onclick={() => {
            quirksOpen = false;
          }}
          class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono"
        >
          Got it
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  {#if SyncDialog}
    <SyncDialog
      bind:open={syncDialogOpen}
      onClose={() => {
        syncDialogOpen = false;
      }}
      onComplete={() => {
        // Reload to unlock the synced identity
        window.location.reload();
      }}
      flowMode="receive"
    />
  {/if}
</div>

<style>
  /* The first run: the fresco across the top, the card below the hands. */
  .first-run {
    --art-h: clamp(220px, 42vh, 460px);
    padding-top: calc(var(--art-h) * 0.74);
  }
  .first-run-art {
    position: fixed;
    inset: 0 0 auto;
    height: var(--art-h);
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.9s ease;
    mask-image: linear-gradient(to bottom, #000 50%, transparent);
  }
  .first-run-art.ready {
    opacity: 1;
  }
  .first-run-art canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  /* The landing page's display face, once: the line that greets you. */
  .first-run :global(.first-run-title) {
    font-family: "Instrument Serif", "Iowan Old Style", Georgia, serif;
    font-weight: 400;
    font-size: 2.25rem;
    line-height: 1;
    letter-spacing: -0.015em;
    text-wrap: balance;
  }
</style>
