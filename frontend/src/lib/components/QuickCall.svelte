<script lang="ts">
  import { broadcastCallStatus } from "$lib/call-status.svelte";
  import GifImage from "./GifImage.svelte";
  import { mediaPrefs } from "$lib/media-prefs.svelte";
  /**
   * /qc - the whole page.
   *
   * Nothing about the call is reimplemented. Once the identity and the
   * throwaway database are in place this hands over to ChatView, which is the
   * same component a room uses: it brings the message list, the composer, the
   * plugin slash commands and VoiceVideoCallView with it. A quick call is a
   * room nobody keeps, so it should look and work like one.
   */
  import { onDestroy, onMount } from "svelte";
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import { Check, Copy, LogIn, Settings2, UserRound } from "@lucide/svelte";
  import { Button } from "$lib/components/ui/button/index.js";
  import { Input } from "$lib/components/ui/input/index.js";
  import * as Card from "$lib/components/ui/card/index.js";
  import AvatarPickerDialog from "$lib/components/AvatarPickerDialog.svelte";
  import CameraPickerDialog from "$lib/components/CameraPickerDialog.svelte";
  import ShareScreenDialog from "$lib/components/ShareScreenDialog.svelte";
  import DeviceCheck from "$lib/components/DeviceCheck.svelte";
  import ChatView from "$lib/components/ChatView.svelte";
  import AppNotices from "$lib/components/AppNotices.svelte";
  import UnlockIdentity from "$lib/components/UnlockIdentity.svelte";
  import FrescoBackdrop from "../../landing/FrescoBackdrop.svelte";
  import { releaseFlash } from "../../landing/handoff";
  import { doorway } from "$lib/doorway.svelte";
  import { identityStore } from "$lib/identity/identity.svelte";
  import { transportState } from "$lib/transport/transport.svelte";
  import { warnBeforeLeavingCall } from "$lib/call-beforeunload";
  import {
    syncSpeakersFromCall,
    watchVisibilityForCall,
  } from "$lib/call-speakers";
  import { profileStore } from "$lib/profile.svelte";
  import {
    adoptAccount,
    backToChoosing,
    chooseAccount,
    endQuickCall,
    hasAccount,
    hostedHere,
    prepareAsGuest,
    quickCall,
    resumableSession,
    quickCallLink,
    rememberQuickProfile,
    setQuickCallCode,
    startAnotherCall,
    startQuickCall,
    teardownQuickCall,
  } from "$lib/quick/quick-call.svelte";

  let name = $state(quickCall.profile.name);
  let remember = $state(quickCall.remembered);
  let pickerOpen = $state(false);
  /** The green room. Closed by default so the page does not grab a camera
   *  from somebody who only wants to type a name and join. */
  let checking = $state(false);
  let copied = $state(false);
  /** True when this page minted the code rather than following a link. */
  let isHost = $state(false);

  // The avatar picker writes straight through to the profile store, so that
  // is the live value once an identity exists; before it does, the remembered
  // one is all there is.
  const avatar = $derived(
    profileStore.avatarUrl ?? quickCall.profile.avatarUrl
  );
  const initial = $derived(name.trim().charAt(0).toUpperCase() || "?");
  const link = $derived(quickCall.code ? quickCallLink(quickCall.code) : "");

  // ChatView's GIF search is a svelte-query consumer and this page is not
  // inside AppView's provider. Without one it throws while mounting, which in
  // Svelte 5 leaves the PREVIOUS route on screen - the page simply does not
  // appear.
  const queryClient = new QueryClient();

  onMount(() => {
    const fromLink = window.location.hash.slice(1);
    // A reload of a call in progress, rather than a fresh arrival. Everything
    // this person already answered is answered again from the tab's own
    // session, so a refresh is a reconnect and not a fresh sign-up.
    const resume = resumableSession(fromLink || "");
    isHost = hostedHere(fromLink || "") ?? !fromLink;
    if (!setQuickCallCode(fromLink || undefined, isHost)) return;
    // The code IS the secret, so it lives in the fragment and never in the
    // path - same reasoning as room invites, see App.svelte.
    if (isHost) {
      history.replaceState(history.state, "", `/qc#${quickCall.code}`);
    }
    if (resume) {
      void resumeCall(resume);
    } else if (!hasAccount()) {
      // With no account on this device there is nothing to choose between.
      void prepareAsGuest();
    }
    // pagehide, not beforeunload: it is the one that fires on mobile when the
    // tab is discarded, and dropping the database is the whole promise here.
    const bye = () => teardownQuickCall();
    window.addEventListener("pagehide", bye);
    return () => window.removeEventListener("pagehide", bye);
  });

  onDestroy(teardownQuickCall);

  /**
   * Walk a refresh back to where it was.
   *
   * A guest comes back under the same mnemonic, so the same DID: the other
   * side sees a reconnect rather than a stranger with a familiar name, and
   * the room's history is pulled back off them by the ordinary digest. An
   * account has to unlock again - its key is never put in session storage -
   * and the effect below carries on from there.
   */
  async function resumeCall(resume: {
    identity: "guest" | "account";
    mnemonic?: string;
    name: string;
    avatarUrl?: string;
    inCall: boolean;
  }) {
    name = resume.name || name;
    nameTouched = true;
    if (resume.identity === "account") {
      chooseAccount();
      return;
    }
    await prepareAsGuest(resume.mnemonic);
    if (resume.inCall && quickCall.stage === "setup") {
      await startQuickCall({ name, avatarUrl: resume.avatarUrl ?? avatar });
    }
  }

  // The app shell does this too, and /qc mounts no app shell: without it the
  // analyser is never fed and nobody's speaking ring ever lights up.
  $effect(() => {
    syncSpeakersFromCall();
  });
  watchVisibilityForCall();
  broadcastCallStatus();

  $effect(() => warnBeforeLeavingCall(transportState.inCall));

  // UnlockIdentity runs the whole unlock itself, remembered password and all,
  // so the only thing left here is to notice that it landed.
  $effect(() => {
    if (quickCall.stage !== "unlocking") return;
    if (!identityStore.isUnlocked || doorway.closing) return;
    void adoptAccount().then(() => {
      // A refresh of a call this account was already in walks straight back
      // in, rather than stopping to ask the questions it already answered.
      const resume = resumableSession(quickCall.code);
      if (resume?.inCall && quickCall.stage === "setup") {
        void startQuickCall({ name, avatarUrl: avatar });
      }
    });
  });

  // Take the name the account (or the remembered profile) turned out to have,
  // unless the person has already typed over it.
  let nameTouched = $state(false);
  $effect(() => {
    if (quickCall.stage !== "setup" || nameTouched) return;
    name = quickCall.profile.name;
  });

  // Join call closes the lobby's hands and flashes the screen white from the
  // touch, as Start Chatting does on the landing page. The call joins
  // meanwhile, and its screen is held back until both are done, so the
  // white fades out onto the call and not onto the lobby going away.
  let backdrop = $state<FrescoBackdrop | null>(null);
  let flashing = $state(false);

  async function join() {
    // Only a guest's name is worth remembering: an account already has one.
    rememberQuickProfile(
      remember && quickCall.identity === "guest"
        ? { name, avatarUrl: avatar }
        : null
    );
    flashing = true;
    const flashed = backdrop?.touchAndFlash() ?? Promise.resolve(false);
    try {
      await Promise.all([flashed, startQuickCall({ name, avatarUrl: avatar })]);
    } finally {
      flashing = false;
      // Joined or failed, the white goes: onto the call, or back onto the
      // lobby with the error on it.
      if (await flashed.catch(() => true)) releaseFlash();
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      // Clipboard denied: the address bar holds the same link.
    }
  }
</script>

<QueryClientProvider client={queryClient}>
  {#if quickCall.stage === "in-call" && !flashing}
    <div class="min-h-dvh bg-background text-foreground font-mono flex">
      <div class="flex min-h-dvh min-w-0 flex-1 flex-col">
        <ChatView
          roomCode={quickCall.roomCode}
          roomName="Quick call"
          selfId={identityStore.did ?? ""}
          onLeave={endQuickCall}
          ephemeral
          inviteLink={link}
        />
      </div>
    </div>
    <!-- The call's errors and the no-microphone row live here now, not
         above the stage - so a quick call needs it as much as the app. -->
    <AppNotices />
  {:else if quickCall.stage === "ended"}
    <div
      class="fresco-page relative min-h-dvh overflow-y-auto bg-background text-foreground flex items-start justify-center p-4 font-mono"
    >
      <!-- Apart again, and dim. -->
      <FrescoBackdrop pose="apart" />
      <Card.Root
        class="relative w-full max-w-sm bg-card border-border text-card-foreground"
      >
        <Card.Header class="pb-4">
          <Card.Title class="display-title">You left the call.</Card.Title>
          <Card.Description class="text-muted-foreground text-xs font-mono">
            Everything it wrote here is gone · anyone still on it carries on
            without you
          </Card.Description>
        </Card.Header>
        <Card.Footer class="flex-col gap-2">
          <Button
            onclick={() => {
              const code = startAnotherCall();
              isHost = true;
              nameTouched = true;
              history.replaceState(history.state, "", `/qc#${code}`);
            }}
            class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono"
          >
            Start a new call
          </Button>
          <Button
            variant="ghost"
            href="/app"
            class="w-full font-mono text-xs text-muted-foreground"
          >
            Go to the app
          </Button>
        </Card.Footer>
      </Card.Root>
    </div>
  {:else if quickCall.stage === "unlocking"}
    <UnlockIdentity onBack={backToChoosing} />
  {:else}
    <div
      class="fresco-page relative min-h-dvh overflow-y-auto bg-background text-foreground flex items-start justify-center p-4 font-mono"
    >
      <!-- Close, not touching: Join call brings them together. -->
      <FrescoBackdrop pose="near" bind:this={backdrop} />
      <Card.Root
        class="relative w-full {checking
          ? 'max-w-md'
          : 'max-w-sm'} bg-card border-border text-card-foreground transition-[max-width]"
      >
        <Card.Header class="pb-4">
          <Card.Title class="display-title">Quick call</Card.Title>
          <Card.Description class="text-muted-foreground text-xs font-mono">
            {#if quickCall.stage === "choosing"}
              No account needed · nothing is kept when you close the tab
            {:else if isHost}
              Send the link · nothing is kept when you close the tab
            {:else}
              You have been invited · nothing is kept when you close the tab
            {/if}
          </Card.Description>
        </Card.Header>

        {#if quickCall.stage === "choosing"}
          <Card.Content class="flex flex-col gap-2">
            <Button onclick={() => void prepareAsGuest()} class="w-full font-mono">
              <UserRound class="size-4" /> Join as a guest
            </Button>
            <Button
              variant="outline"
              onclick={chooseAccount}
              class="w-full font-mono"
            >
              <LogIn class="size-4" /> Use my account
            </Button>
            <p class="text-xs text-muted-foreground font-mono leading-relaxed">
              Either way the call is disposable: it never joins your saved
              rooms, and its chat goes when the tab does.
            </p>
          </Card.Content>
        {:else}
          <Card.Content class="flex flex-col items-center gap-4">
            <button
              type="button"
              onclick={() => (pickerOpen = true)}
              aria-label="Pick profile picture"
              class="relative group flex size-24 items-center justify-center rounded-full overflow-hidden bg-primary/20 ring-2 ring-border hover:ring-primary/60 transition-all cursor-pointer focus:outline-none focus:ring-primary"
            >
              {#if avatar}
                <GifImage
                  src={avatar}
                  alt=""
                  class="size-full object-cover"
                  animate={mediaPrefs.gifAutoplay ? true : "hover"}
                />
              {:else}
                <span
                  class="initial text-3xl font-semibold text-primary font-mono select-none"
                  >{initial}</span
                >
              {/if}
              <div
                class="absolute inset-0 rounded-full flex items-center justify-center bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity"
              >
                <span class="text-white text-xs font-mono">Change</span>
              </div>
            </button>

            <Input
              bind:value={name}
              autocomplete="off"
              oninput={() => (nameTouched = true)}
              maxlength={64}
              placeholder="Your display name"
              class="border-input text-foreground placeholder:text-muted-foreground font-mono text-center focus-visible:ring-ring"
            />

            <button
              type="button"
              onclick={() => (checking = !checking)}
              class="flex w-full items-center justify-center gap-1.5 text-xs font-mono text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              <Settings2 class="size-3.5" />
              {checking ? "Hide camera and mic" : "Check camera and mic"}
            </button>
            <DeviceCheck open={checking} />

            {#if quickCall.identity === "account"}
              <p class="text-xs text-muted-foreground font-mono text-center">
                Calling as your account · the call itself is still disposable
              </p>
            {:else}
              <label
                class="flex items-start gap-2.5 cursor-pointer group self-start"
              >
                <input
                  type="checkbox"
                  bind:checked={remember}
                  class="mt-0.5 w-4 h-4 rounded border-input bg-background accent-primary cursor-pointer"
                />
                <span
                  class="text-xs text-muted-foreground group-hover:text-foreground transition-colors font-mono leading-relaxed"
                >
                  Remember this name and picture for next time
                </span>
              </label>
            {/if}

            {#if quickCall.stage === "failed"}
              <p class="text-xs text-destructive font-mono text-center">
                {quickCall.error ?? "Could not join the call."}
              </p>
            {/if}
          </Card.Content>

          <Card.Footer class="flex-col gap-3">
            <Button
              onclick={join}
              disabled={quickCall.stage === "joining" || flashing}
              class="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-mono"
            >
              {quickCall.stage === "joining" || flashing ? "Joining..." : "Join call"}
            </Button>

            <div class="w-full space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm font-mono text-foreground">
                  Call link
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onclick={copyLink}
                  class="font-mono text-xs"
                >
                  {#if copied}
                    <Check class="size-3.5" /> Copied
                  {:else}
                    <Copy class="size-3.5" /> Copy link
                  {/if}
                </Button>
              </div>
              <p class="text-xs text-muted-foreground font-mono leading-relaxed">
                Anyone with this link can join, so send it to the people you
                mean to talk to.
              </p>
            </div>
          </Card.Footer>
        {/if}
      </Card.Root>
    </div>
  {/if}

  <AvatarPickerDialog open={pickerOpen} onClose={() => (pickerOpen = false)} />
  <!-- The call's camera and share buttons only OPEN these (uiState flags);
       the app mounts them in SidebarControls, which /qc has none of, so
       both buttons did nothing here. -->
  <CameraPickerDialog />
  <ShareScreenDialog />
</QueryClientProvider>
