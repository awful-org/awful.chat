<script lang="ts">
  import {
    CornerUpLeft,
    Mic,
    MicOff,
    PhoneOff,
    PictureInPicture2,
    Video,
    VideoOff,
    X,
  } from "@lucide/svelte";
  import { Tip } from "$lib/components/ui/tooltip";
  import { draggable } from "$lib/actions/draggable";
  import {
    BAR_HEIGHT,
    panelHeight,
    panelWidth,
    callPipPanel,
    callPipPanelShown,
    closeCallPipPanel,
    defaultPanelPosition,
    clampPanelToViewport,
  } from "$lib/call-pip.svelte";
  import { toggleMute, cameraOnPressed, leaveCall } from "$lib/transport/call.svelte";
  import { requestReturnToCall } from "$lib/ui-state.svelte";
  import { transportState } from "$lib/transport/transport.svelte";
  import { roomsStore } from "$lib/rooms.svelte";
  import { displayPrefs } from "$lib/display-prefs.svelte";
  import { speakers } from "$lib/speakers.svelte";
  import {
    spotlightStore,
    browserPipSupported,
    enterBrowserPip,
    exitBrowserPip,
    settleCallPip,
  } from "$lib/call-spotlight.svelte";
  import { pipLayoutVideo } from "$lib/call-pip-layout";
  import { VIDEO_UNAVAILABLE_REASON, videoUnavailable } from "$lib/call-media-e2ee";

  // Read the shared spotlight from AppView.
  const spotlightTile = $derived(spotlightStore.spotlightTile);

  // A browser that cannot encrypt video cannot start a camera
  // (call-media-e2ee.ts); stopping one stays possible.
  const cameraBlocked = $derived(
    videoUnavailable(transportState.mediaE2ee.mode) && transportState.cameraOff
  );
  const uid = $props.id();
  const videoBlockedId = `${uid}-video-blocked`;

  function handlePipVideoClick(): void {
    void requestReturnToCall();
  }

  // The CALL's room, not the one on screen (that is the whole reason the
  // panel is showing). A DM room code is a hash of the two DIDs, so the
  // counterparty comes from the stored DM room, the same way returnToCall
  // finds it.
  const panelRoomName = $derived.by(() => {
    const code = transportState.callRoomCode;
    if (!code) return "Call";
    if (code.startsWith("dm-")) {
      const did = roomsStore.dmRooms.find((r) => r.roomCode === code)
        ?.participantDid;
      return (did && transportState.peerNames.get(did)) || "Direct message";
    }
    return roomsStore.rooms.find((r) => r.roomCode === code)?.name || code.slice(0, 12);
  });

  function togglePip(): void {
    if (callPipPanel.browserPip) void exitBrowserPip();
    else void enterBrowserPip(() => void requestReturnToCall());
  }

  // panelWidth reads window.innerWidth, which is not reactive; bump this on
  // resize so the derived width recomputes.
  let viewportTick = $state(0);
  function clampToViewport(): void {
    viewportTick++;
    clampPanelToViewport(hasVideo);
  }

  // Initialize position on first mount
  $effect(() => {
    if (callPipPanel.x === 0 && callPipPanel.y === 0) {
      Object.assign(callPipPanel, defaultPanelPosition());
    }
  });

  // Whether the call's own view is on screen. The panel only ever floats
  // when it is not.
  const view = $derived({
    inCall: transportState.inCall,
    onCallView: transportState.uiRoomCode === transportState.callRoomCode,
  });

  // A close, or a panel opened by hand, lasts for this visit away from the
  // call: going back to the call's room, or the call ending, resets it.
  // Coming back to the call's view also closes a browser window: the call
  // is on screen again.
  $effect(() => {
    settleCallPip(view);
  });

  // Automatic with the setting on; otherwise only once asked for by hand.
  const shown = $derived(callPipPanelShown(displayPrefs.callPip, view));

  const isSpeaking = $derived(
    spotlightTile && speakers.speaking.has(spotlightTile.peerId)
  );

  // Voice-only call: nothing worth a video body, so the panel is its bar.
  const hasVideo = $derived(spotlightStore.tiles.some((tile) => !!tile.videoTrack || tile.kind === "plugin"));
  const height = $derived(panelHeight(hasVideo));
  const width = $derived.by(() => {
    void viewportTick;
    return panelWidth();
  });

  const btn =
    "inline-flex size-8 [@media(pointer:coarse)]:size-10 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground";
</script>

<svelte:window onresize={clampToViewport} />


{#if shown}
  <!--
    z-50 is the app's chrome layer, shared with context menus and dialogs.
    The panel floats over the call without stealing focus the way a modal would.
  -->
  <div
    class="fixed z-50 flex flex-col overflow-hidden rounded-lg border border-border bg-card shadow-2xl"
    style="left: {callPipPanel.x}px; top: {callPipPanel.y}px; width: {width}px; height: {height}px;"
  >
    <!-- Title bar: draggable, contains controls -->
    <div
      use:draggable={{
        get: () => ({ x: callPipPanel.x, y: callPipPanel.y }),
        set: (pos) => {
          callPipPanel.x = pos.x;
          callPipPanel.y = pos.y;
        },
        size: () => ({ width, height }),
      }}
      class="flex shrink-0 cursor-grab touch-none items-center gap-1.5 border-b border-border bg-muted/40 pl-2.5 pr-1.5 active:cursor-grabbing"
      style="height: {BAR_HEIGHT}px"
    >
      <!-- One row: the room (the drag handle), then the controls. -->
      <span class="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-medium">
        <span
          class="size-2 shrink-0 rounded-full {isSpeaking
            ? 'animate-pulse bg-primary'
            : 'bg-green-500'}"
        ></span>
        <span class="truncate">{panelRoomName}</span>
      </span>

      <Tip text={transportState.muted ? "Unmute" : "Mute"}>
        {#snippet children(props)}
          <button
            {...props}
            type="button"
            onclick={() => void toggleMute()}
            aria-label={transportState.muted ? "Unmute" : "Mute"}
            class="{btn} {transportState.muted ? 'text-red-400' : ''}"
          >
            {#if transportState.muted}
              <MicOff class="size-4" />
            {:else}
              <Mic class="size-4" />
            {/if}
          </button>
        {/snippet}
      </Tip>

      {#if cameraBlocked}
        <span id={videoBlockedId} class="sr-only">{VIDEO_UNAVAILABLE_REASON}</span>
      {/if}
      <Tip text={cameraBlocked ? VIDEO_UNAVAILABLE_REASON : transportState.cameraOff ? "Start camera" : "Stop camera"}>
          {#snippet children(props)}
            <button
              {...props}
              type="button"
              onclick={cameraBlocked ? undefined : cameraOnPressed}
              aria-disabled={cameraBlocked || undefined}
              disabled={transportState.cameraPending}
              aria-busy={transportState.cameraPending}
              {...(cameraBlocked ? { "aria-describedby": videoBlockedId } : {})}
              aria-label={transportState.cameraOff ? "Start camera" : "Stop camera"}
              class="{btn} disabled:cursor-wait disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground {transportState.cameraPending ? 'animate-pulse' : ''}"
            >
              {#if transportState.cameraOff}
                <VideoOff class="size-4" />
              {:else}
                <Video class="size-4" />
              {/if}
            </button>
          {/snippet}
        </Tip>

        <!-- Only with a picture to float: a voice-only call has nothing to put
             in a browser picture-in-picture window. -->
        {#if hasVideo && browserPipSupported()}
          <Tip text={callPipPanel.browserPip ? "Exit picture-in-picture" : "Picture-in-picture"}>
            {#snippet children(props)}
              <button
                {...props}
                type="button"
                onclick={togglePip}
                aria-label={callPipPanel.browserPip ? "Exit picture-in-picture" : "Picture-in-picture"}
                class="{btn} {callPipPanel.browserPip ? 'text-primary' : ''}"
              >
                <PictureInPicture2 class="size-4" />
              </button>
            {/snippet}
          </Tip>
        {/if}

        <Tip text="Back to call">
          {#snippet children(props)}
            <button
              {...props}
              type="button"
              onclick={() => void requestReturnToCall()}
              aria-label="Back to call"
              class={btn}
            >
              <CornerUpLeft class="size-4" />
            </button>
          {/snippet}
        </Tip>

        <Tip text="Leave call">
          {#snippet children(props)}
            <button
              {...props}
              type="button"
              onclick={() => leaveCall()}
              aria-label="Leave call"
              class="{btn} bg-red-600 text-white hover:bg-red-700 hover:text-white"
            >
              <PhoneOff class="size-4" />
            </button>
          {/snippet}
        </Tip>

      <!-- Hides the panel for this call; the call itself carries on. A
           neutral hover, not red: red is the leave-call button beside it,
           and two red buttons read as two ways to hang up. -->
      <Tip text="Close">
        {#snippet children(props)}
          <button
            {...props}
            type="button"
            onclick={closeCallPipPanel}
            aria-label="Close call panel"
            class="inline-flex size-8 [@media(pointer:coarse)]:size-10 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X class="size-4" />
          </button>
        {/snippet}
      </Tip>
    </div>

    <!-- Each surface computes the shared layout against its own bounds. -->
    {#if hasVideo}
      <button
        type="button"
        class="relative flex-1 overflow-hidden bg-black cursor-pointer"
        onclick={handlePipVideoClick}
        aria-label="Click to return to call"
      >
        <video
          class="absolute inset-0 w-full h-full object-contain bg-black"
          autoplay
          muted
          playsinline
          use:pipLayoutVideo={{ width, height: height - BAR_HEIGHT, active: true }}
        ></video>
      </button>
    {/if}
  </div>
{/if}
