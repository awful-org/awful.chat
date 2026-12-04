<script lang="ts">
  import GifImage from "./GifImage.svelte";
  import { mediaPrefs } from "$lib/media-prefs.svelte";
  import { uiState } from "$lib/ui-state.svelte";
  import {
    Camera,
    Headphones,
    HeadphoneOff,
    Mic,
    MicOff,
    Monitor,
    PhoneOff,
    Settings,
  } from "@lucide/svelte";
  import { transportState } from "$lib/transport/transport.svelte";
  import {
    toggleMute,
    cameraOnPressed,
    shareScreenPressed,
    leaveCall,
  } from "$lib/transport/call.svelte";
  import {
    profileStore,
    getScopedProfile,
    saveScopedFields,
    saveAvatar,
    loadProfile,
  } from "$lib/profile.svelte";
  import { nameEffectStyle } from "$lib/name-effect";
  import { displayPrefs } from "$lib/display-prefs.svelte";
  import AvatarPickerDialog from "$lib/components/AvatarPickerDialog.svelte";
  import SettingsDialog from "$lib/components/SettingsDialog.svelte";
  import ShareScreenDialog from "$lib/components/ShareScreenDialog.svelte";
  import CameraPickerDialog from "$lib/components/CameraPickerDialog.svelte";
  import { Tip } from "$lib/components/ui/tooltip";
  import DeviceSyncDialog from "$lib/components/DeviceSyncDialog.svelte";
  import { toggleDeafen } from "$lib/transport/call.svelte";
  import { loadWhatsNew, whatsNew } from "$lib/whats-new.svelte";
  import { VIDEO_UNAVAILABLE_REASON, videoUnavailable } from "$lib/call-media-e2ee";

  // Once per page: the list is small, and the dot on Settings needs it.
  void loadWhatsNew();

  interface Props {
    /** Icon-rail layout: no name, no status text, controls stacked. */
    collapsed?: boolean;
  }
  let { collapsed = false }: Props = $props();

  // A browser that cannot encrypt video cannot start a camera or a share
  // (call-media-e2ee.ts). Stopping one stays possible.
  const videoBlocked = $derived(videoUnavailable(transportState.mediaE2ee.mode));
  const cameraBlocked = $derived(videoBlocked && transportState.cameraOff);
  const shareBlocked = $derived(videoBlocked && !transportState.screenSharing);
  const uid = $props.id();
  const videoBlockedId = `${uid}-video-blocked`;

  // In a column the buttons must grow across, not along, the axis.
  const mediaBtnWidth = $derived(collapsed ? "w-full" : "flex-1");

  let avatarDialogOpen = $state(false);
  let audioSettingsOpen = $state(false);

  // Open-settings requests from elsewhere (profile card edit button).
  $effect(() => {
    if (uiState.settingsOpenRequested) {
      uiState.settingsOpenRequested = false;
      audioSettingsOpen = true;
    }
  });
  // Owned here (not in SettingsDialog) so the sync dialog survives the settings
  // dialog closing on mobile - see SessionSettings onOpenSync.
  let syncDialogOpen = $state(false);
  let syncFlowMode = $state<"receive" | "generate-qr" | "scan-qr">("receive");

  $effect(() => {
    loadProfile();
  });

  // Manifest shortcut: long-press the installed icon > "Pair a device".
  $effect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("sync") !== "1") return;
    syncFlowMode = "generate-qr";
    syncDialogOpen = true;
    params.delete("sync");
    const query = params.toString();
    // The entry's state is the place open: kept, as is the rest of the url.
    history.replaceState(
      history.state,
      "",
      window.location.pathname +
        (query ? `?${query}` : "") +
        window.location.hash
    );
  });

  const sidebarRoomCode = $derived(
    displayPrefs.showRoomProfileInSidebar &&
      transportState.roomCode?.startsWith("rd2_")
      ? transportState.roomCode
      : null
  );
  const sidebarProfile = $derived(getScopedProfile(sidebarRoomCode));
  const sidebarInitial = $derived(
    (sidebarProfile.nickname || "?").charAt(0).toUpperCase()
  );
</script>

<div class="shrink-0 flex flex-col bg-card border-t border-sidebar-border">
  <!-- In-call media row -->
  {#if transportState.inCall}
    <div
      class="flex px-2 py-2 border-b border-sidebar-border {collapsed
        ? 'flex-col gap-1'
        : 'items-center justify-stretch gap-1'}"
    >
      {#if videoBlocked}
        <span id={videoBlockedId} class="sr-only">{VIDEO_UNAVAILABLE_REASON}</span>
      {/if}
      <Tip
        text={cameraBlocked
          ? VIDEO_UNAVAILABLE_REASON
          : transportState.cameraOff
            ? "Turn on camera"
            : "Turn off camera"}
      >
        {#snippet children(props)}
      <button
        {...props}
        type="button"
        onclick={cameraBlocked ? undefined : cameraOnPressed}
        aria-disabled={cameraBlocked || undefined}
        {...(cameraBlocked ? { "aria-describedby": videoBlockedId } : {})}
        disabled={transportState.cameraPending}
        aria-busy={transportState.cameraPending}
        class:animate-pulse={transportState.cameraPending}
        aria-label={transportState.cameraOff
          ? "Turn on camera"
          : "Turn off camera"}
        aria-pressed={!transportState.cameraOff}
        class="flex {mediaBtnWidth} items-center justify-center rounded-md h-9 transition-colors
          {cameraBlocked
          ? 'bg-secondary text-secondary-foreground opacity-50 cursor-not-allowed'
          : transportState.cameraOff
          ? 'cursor-pointer bg-secondary text-secondary-foreground hover:bg-secondary/80'
          : 'cursor-pointer bg-primary/20 text-primary ring-1 ring-primary/50 hover:bg-primary/30'}"
      >
        <!-- The icon is the state (lit when on); the label is what a press
             does. Red is kept for muted, deafened and leaving. -->
        <Camera class="size-4" />
      </button>
        {/snippet}
      </Tip>

      <Tip
        text={shareBlocked
          ? VIDEO_UNAVAILABLE_REASON
          : transportState.screenSharing
            ? "Stop screen share"
            : "Share screen"}
      >
        {#snippet children(props)}
      <button
        {...props}
        type="button"
        onclick={shareBlocked ? undefined : shareScreenPressed}
        aria-disabled={shareBlocked || undefined}
        {...(shareBlocked ? { "aria-describedby": videoBlockedId } : {})}
        disabled={transportState.screenSharePending}
        aria-busy={transportState.screenSharePending}
        class:animate-pulse={transportState.screenSharePending}
        aria-label={transportState.screenSharing
          ? "Stop screen share"
          : "Share screen"}
        aria-pressed={transportState.screenSharing}
        class="flex {mediaBtnWidth} items-center justify-center rounded-md h-9 transition-colors
          {shareBlocked
          ? 'bg-secondary text-secondary-foreground opacity-50 cursor-not-allowed'
          : transportState.screenSharing
          ? 'cursor-pointer bg-primary/20 text-primary ring-1 ring-primary/50 hover:bg-primary/30'
          : 'cursor-pointer bg-secondary text-secondary-foreground hover:bg-secondary/80'}"
      >
        <Monitor class="size-4" />
      </button>
        {/snippet}
      </Tip>

      <Tip text="Leave call">
        {#snippet children(props)}
      <button
        {...props}
        type="button"
        onclick={leaveCall}
        aria-label="Leave call"
        class="flex {mediaBtnWidth} items-center justify-center rounded-md h-9 cursor-pointer transition-colors bg-destructive/20 text-destructive hover:bg-destructive/30"
      >
        <PhoneOff class="size-4" />
      </button>
        {/snippet}
      </Tip>
    </div>
  {/if}

  <div
    class="flex w-full {collapsed
      ? 'flex-col items-center gap-2 px-1 py-3'
      : 'gap-2 px-2 py-4.25 justify-between'}"
  >
    <div class="flex items-center gap-2 {collapsed ? 'flex-col' : ''}">
      <div class="relative">
        <button
          type="button"
          onclick={() => {
            avatarDialogOpen = true;
          }}
          aria-label="Change profile picture"
          class="relative flex size-9 items-center justify-center rounded-full overflow-hidden bg-primary/20 hover:ring-2 hover:ring-primary/50 transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary"
        >
          {#if sidebarProfile.avatarUrl}
            <GifImage
              src={sidebarProfile.avatarUrl}
              alt="Avatar"
              class="size-full object-cover"
              animate={mediaPrefs.gifAutoplay ? true : "hover"}
            />
          {:else}
            <span
              class="initial text-sm font-semibold text-primary font-mono select-none"
              >{sidebarInitial}</span
            >
          {/if}
        </button>
        <!-- Connection status dot: always shown, not gated on showConnectionInfo.
             That setting controls only the floating panel on the right. -->
        <div
          class="absolute -bottom-0.5 -right-0.5 size-3 rounded-full ring-2 ring-card
          {transportState.relayConnected ? 'bg-primary' : 'bg-yellow-500'}"
        ></div>
      </div>

      <!-- Name + status -->
      {#if !collapsed}
        {@const effectStyle = nameEffectStyle(
          sidebarProfile.nameEffect,
          sidebarProfile.color ?? undefined,
          sidebarProfile.gradient2 ?? undefined,
          sidebarProfile.gradient3 ?? undefined,
          sidebarProfile.nameShimmer ?? undefined,
          sidebarProfile.nameGlow ?? undefined
        )}
        <div class="flex flex-col gap-1.5 mt-1 w-full min-w-0">
          <div class="flex items-baseline w-full min-w-0">
            <span
              class="truncate max-w-26 text-xs font-semibold text-foreground font-mono leading-tight {effectStyle.class}"
              style={effectStyle.style ||
                (sidebarProfile.color ? `color: ${sidebarProfile.color}` : "")}
              >{sidebarProfile.nickname}</span
            >
          </div>
          <!-- Connection status text: always shown, not gated on showConnectionInfo.
               That setting controls only the floating panel on the right. -->
          <div class="text-xs text-muted-foreground font-mono leading-tight">
            {transportState.relayConnected ? "Connected" : "Connecting..."}
          </div>
        </div>
      {/if}
    </div>

    <!-- Mic, Deafen, Settings -->
    <div
      class="flex items-center gap-0.5 {collapsed ? 'flex-col' : 'justify-end'}"
    >
      <Tip
        text={transportState.muted ? "Unmute" : "Mute"}
        side={collapsed ? "right" : "top"}
      >
        {#snippet children(props)}
      <button
        {...props}
        type="button"
        onclick={toggleMute}
        aria-label={transportState.muted ? "Unmute" : "Mute"}
        aria-pressed={transportState.muted}
        class="flex items-center justify-center rounded-md size-8 cursor-pointer transition-colors
          {transportState.muted
          ? 'bg-destructive/20 text-destructive hover:bg-destructive/30'
          : 'text-muted-foreground hover:text-foreground hover:bg-muted'}"
      >
        {#if transportState.muted}
          <MicOff class="size-4" />
        {:else}
          <Mic class="size-4" />
        {/if}
      </button>
        {/snippet}
      </Tip>

      <Tip
        text={transportState.deafened ? "Undeafen" : "Deafen"}
        side={collapsed ? "right" : "top"}
      >
        {#snippet children(props)}
      <button
        {...props}
        type="button"
        onclick={toggleDeafen}
        aria-label={transportState.deafened ? "Undeafen" : "Deafen"}
        aria-pressed={transportState.deafened}
        class="flex items-center justify-center rounded-md size-8 cursor-pointer transition-colors
          {transportState.deafened
          ? 'bg-destructive/20 text-destructive hover:bg-destructive/30'
          : 'text-muted-foreground hover:text-foreground hover:bg-muted'}"
      >
        {#if transportState.deafened}
          <HeadphoneOff class="size-4" />
        {:else}
          <Headphones class="size-4" />
        {/if}
      </button>
        {/snippet}
      </Tip>

      <Tip text="Settings" side={collapsed ? "right" : "top"}>
        {#snippet children(props)}
      <button
        {...props}
        type="button"
        onclick={() => (audioSettingsOpen = true)}
        aria-label={whatsNew.unseen ? "Settings, new release" : "Settings"}
        class="relative flex items-center justify-center rounded-md size-8 cursor-pointer transition-colors text-muted-foreground hover:text-foreground hover:bg-muted"
      >
        <Settings class="size-4" />
        {#if whatsNew.unseen}
          <!-- A release this device has not opened: Settings > What's new. -->
          <span class="absolute right-1 top-1 size-2 rounded-full bg-primary ring-2 ring-background"></span>
        {/if}
      </button>
        {/snippet}
      </Tip>
    </div>
  </div>
</div>

<AvatarPickerDialog
  open={avatarDialogOpen}
  scopeKey={sidebarRoomCode}
  value={sidebarProfile.avatarUrl}
  name={sidebarProfile.nickname}
  onSave={(url) =>
    sidebarRoomCode
      ? saveScopedFields(sidebarRoomCode, { pfpURL: url ?? null })
      : saveAvatar(url)}
  onClose={() => {
    avatarDialogOpen = false;
  }}
/>

<ShareScreenDialog />
<CameraPickerDialog />

<SettingsDialog
  bind:open={audioSettingsOpen}
  onClose={() => {
    audioSettingsOpen = false;
  }}
  onOpenSync={(mode) => {
    syncFlowMode = mode;
    syncDialogOpen = true;
  }}
/>

<DeviceSyncDialog
  bind:open={syncDialogOpen}
  flowMode={syncFlowMode}
  onClose={() => {
    syncDialogOpen = false;
  }}
/>
