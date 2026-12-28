<script lang="ts">
  import { untrack } from "svelte";
  import { Tip } from "$lib/components/ui/tooltip";
  import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
  } from "$lib/components/ui/dialog";
  import AudioSettings from "./settings/AudioSettings.svelte";
  import { formatReactorNames } from "$lib/reaction-names";
  import GifImage from "./GifImage.svelte";
  import { RELAY_TIP, TURN_TIP } from "$lib/copy";
  import {
    addToPhonebook,
    isInPhonebook,
    openDmPanel,
    removeFromPhonebook,
  } from "$lib/transport/dm.svelte";
  import { refreshPhonebook } from "$lib/rooms.svelte";
  import UserProfileCard from "./UserProfileCard.svelte";
  import PeerConnectionDetails from "./PeerConnectionDetails.svelte";
  import CallCameraPicture from "./CallCameraPicture.svelte";
  import { pictureControls } from "$lib/camera-picture";
  import {
    getVoicePeerVolume,
    isVoiceWithheld,
    setVoicePeerVolume,
    setVoiceWithheld,
    voiceWithheldReason,
    voiceProcessing,
    retryMicrophone,
  } from "$lib/transport/voice.svelte";
  import { canWithholdVoiceFrom } from "$lib/voice-withhold-menu";
  import {
    UNITY_STOP,
    formatGain,
    gainToSlider,
    sliderToGain,
  } from "$lib/audio/volume-curve";
  import {
    transportState,
    _transport,
    selfId,
    peerIdToDid,
    isRelayed,
    peerId as selfPeerId,
  } from "$lib/transport/transport.svelte";
  import {
    setTransmissionOutputVolume,
    muteTransmission,
    unmuteTransmission,
    rememberTransmissionVolume,
    stopWatchingTransmission,
    watchTransmission,
  } from "$lib/transport/transmission.svelte";
  import {
    joinCall,
    leaveCall,
    cameraOnPressed,
    shareScreenPressed,
    stopScreenShare,
    toggleMute,
    toggleDeafen,
  } from "$lib/transport/call.svelte";
  import { speakers } from "$lib/speakers.svelte";
  import { currentVoiceChannel } from "$lib/transport/voice-channels";
  import { peersInCall } from "$lib/transport/voice-channel";
  import { stageCall } from "$lib/channel-ui";
  import { callFocus, autofocusEffect } from "$lib/call-focus.svelte";
  import { latestWatched } from "$lib/watch-presence";
  import { requestReturnToCall } from "$lib/ui-state.svelte";
  import { callPipPanel } from "$lib/call-pip.svelte";
  import { browserPipSupported, callPipOpen, enterBrowserPip, exitBrowserPip, toggleCallPip } from "$lib/call-spotlight.svelte";
  import { spotlightStore } from "$lib/call-spotlight.svelte";
  import {
    closePopout,
    openPopout,
    poppedOut,
    popoutSupported,
  } from "$lib/call-popout.svelte";

  import {
    EarOff,
    Eye,
    Mic,
    MicOff,
    Camera,
    CameraOff,
    Monitor,
    MonitorOff,
    PhoneOff,
    Phone,
    Loader2,
    Maximize,
    Minimize,
    Radio,
    CopyX,
    HeadphoneOff,
    Headphones,
    Volume2,
    Volume1,
    VolumeX,
    Workflow,
    Puzzle,
    X as XIcon,
    Pin,
    PinOff,
    LogIn,
    SquareArrowOutUpRight,
    SquareArrowDownLeft,
    Lock,
  } from "@lucide/svelte";
  import { Check, Columns2, MessageCircle, MonitorIcon, PictureInPicture2, SlidersHorizontal, SunMedium, User as UserIcon, UserPlus, UserRoundMinus } from "@lucide/svelte";
import { loadProfile, getScopedProfile } from "$lib/profile.svelte";
import {
  displayPrefs,
  setCallStageHeight,
} from "$lib/display-prefs.svelte";
import { cn } from "$lib/utils";
import { callTilesState, refreshCallTiles } from "$lib/plugins/call-tiles.svelte";
  import { callPeople } from "$lib/plugins/call-people";
import { getManifest, getPlugin } from "$lib/plugins/registry";
import { getCardState, onCardStateChange } from "$lib/plugins/state.svelte";
import { makeHostApi } from "$lib/plugins/host";
import { getMessage } from "$lib/storage";
import type { CallTileMenuItem } from "$lib/plugins/api";
import {
  buildTileMenu,
  tileMenuHeight,
  tileMenuState,
  type TileMenuAction,
  type TileMenuIcon,
  type TileMenuRow,
  type TileMenuState,
} from "$lib/call-tile-menu";
import PluginCallTileView from "./PluginCallTileView.svelte";
import SplitHandle from "./SplitHandle.svelte";
import { resolveSplit } from "$lib/call-split";
import {
  SettlingMeasure,
  sameTileRects,
  type TileRects,
} from "$lib/call-tile-rects";
import { stageCameraHidden, stageCameraShown } from "$lib/call-cameras.svelte";
import { remoteCameraTileId } from "$lib/call-tiles";
import PluginIcon from "$lib/plugins/PluginIcon.svelte";
import { peerQualityState, voiceLinkState, voiceRouteState } from "$lib/call-peer-quality.svelte";
import type { PeerVoiceQuality } from "$lib/call-quality";
import {
  ambientStyle,
  glowFor,
  primeGlow,
  rimStyle,
} from "$lib/avatar-glow.svelte";
  import { Slider } from "./ui/slider";
  import CallLayoutMenu from "./CallLayoutMenu.svelte";
  import { visibleHeight } from "$lib/visible-height";
  import { callLayoutPrefs, setCallLayoutPrefs } from "$lib/call-layout-prefs.svelte";
  import { callGridRects, callLayoutGroups, cameraStripGeometry, createCameraStripState, filterCallTiles, selectCameraStrip } from "$lib/call-layout";
  import { spotlight } from "$lib/spotlight";
  import {
    TILE_MEDIA_NOTICE_COPY,
    VIDEO_ENCRYPTED_LABEL,
    VIDEO_ENCRYPTED_TIP,
    VIDEO_UNAVAILABLE_REASON,
    tileMediaKind,
    tileMediaNotice,
    videoUnavailable,
    type TileMediaNotice,
  } from "$lib/call-media-e2ee";

  interface Props {
    /** The call stage is a column beside the chat, not a band above it. */
    beside?: boolean;
  }
    let {
    beside = false,
    /**
     * What the red hang-up does. Defaults to leaving the CALL and staying in
     * the room, which is right for a room: the conversation outlives the call.
     * /qc overrides it, because there the call IS the thing - hanging up ends
     * it the way it does in every other call app.
     */
    onHangUp = leaveCall,
    /**
     * Whether a tile menu offers the things that outlast the call: message
     * this person, view their profile, keep them in the phonebook. Off for
     * /qc, where the identity on the other side exists for as long as their
     * tab does - a saved contact for somebody who cannot be contacted again
     * is not a feature, and opening a DM would persist a room for them.
     * What the menu keeps there is what is about the CALL: their volume,
     * the spotlight, fullscreen, picture-in-picture.
     */
    personActions = true,
    /**
     * The camera/mic/screen-share-quality gear on the call bar. /qc has no
     * sidebar to reach Settings from mid-call, so it needs this control;
     * the app does, and showing a second way to the same dialog there is
     * just clutter on the bar people are trying to hang up from.
     */
    showDeviceSettings = false,
  }: {
    beside?: boolean;
    onHangUp?: () => void;
    personActions?: boolean;
    showDeviceSettings?: boolean;
  } = $props();

  /**
   * The device picker, opened from the call bar.
   *
   * It has to live HERE rather than in the app's settings dialog, because
   * /qc has no sidebar and therefore no settings at all: once a quick call
   * started, there was no way to change camera, microphone or speaker.
   * Putting it on the controls fixes that and saves the app several clicks
   * for the thing people reach for mid-call anyway.
   */
  let deviceSettingsOpen = $state(false);

  $effect(() => {
    loadProfile();
  });

  interface TileData {
    id: string;
    label: string;
    avatarUrl?: string | null;
    isLocal: boolean;
    kind: "camera" | "screen" | "transmission" | "plugin";
    videoTrack: MediaStreamTrack | null;
    audioTrack?: MediaStreamTrack | null;
    peerId: string;
    muted?: boolean;
    deafened?: boolean;
    /** Announced in the call but their voice link is not up yet. */
    connecting?: boolean;
    /** Per-peer voice verdict from the shared quality map; undefined until
     *  any event lands. Drives the degraded/failed ring and chip. */
    quality?: PeerVoiceQuality;
    /** getStats saw the consumer stop advancing - a track object exists
     *  but proves nothing about whether RTP is still arriving
     *  (sfu-audit finding 14). */
    stalled?: boolean;
    /** True when this is a screen-share transmission tile that hasn't been joined yet. */
    isPending?: boolean;
    /** The SFU producerId - only set on pending transmission tiles. */
    producerId?: string;
    /** Plugin tiles: which card renders in this tile. */
    pluginId?: string;
    cardId?: string;
    pluginRoomCode?: string;
    /** Plugin tiles: names using it, for the audience chip. */
    pluginViewers?: string[];
    /** Plugin tiles: joining also focuses it (the plugin's choice). */
    pluginFocusOnJoin?: boolean;
  }

  let {
    peerNames,
    peerAvatars,
    transmissionOutputVolume,
    participants,
    localCameraStream,
    localScreenStream,
    inCall,
    muted,
    micProblem,
    deafened,
    cameraOff,
    screenSharing,
    pendingTransmissions = new Map<string, string>(),
    watchingTransmissions = new Map<string, string>(),
    callPeerStates = new Map<string, { muted: boolean; deafened: boolean }>(),
  } = $derived(transportState);

  // With no microphone the mic button does not mute: it says so, in the
  // amber of the bar above the call (AppNotices), and a press tries the
  // microphone again.
  let micRetrying = $state(false);
  const micTip = $derived(
    micProblem
      ? micRetrying
        ? "Trying the microphone..."
        : "Nobody can hear you: try the microphone again"
      : muted
        ? "Unmute microphone"
        : "Mute microphone"
  );
  const micLabel = $derived(
    micProblem ? "Microphone unavailable, try again" : muted ? "Unmute microphone" : "Mute microphone"
  );
  async function onMicButton() {
    if (!micProblem) return toggleMute();
    if (micRetrying) return;
    micRetrying = true;
    try {
      await retryMicrophone();
    } finally {
      micRetrying = false;
    }
  }

  // Only the call this stage is for (channel-ui.ts stageCall): ours when it
  // is in the room on screen - our room AND our voice channel, so people in
  // the room's other voice channels are not drawn as tiles of it - else the
  // room's original call, the one "Join call" joins. Peers of another room's
  // call are still tracked (we stay subscribed to rooms we switched away
  // from), and reading the whole set drew them as tiles in whatever call
  // this view showed.
  const callPeerIds = $derived.by(() => {
    const call = stageCall(transportState.roomCode, currentVoiceChannel());
    if (!call) return new Set<string>();
    const me = selfPeerId();
    return new Set(
      peersInCall(transportState.callPeerRooms, transportState.callPeerVoiceChannels, call).filter(
        (p) => p !== me
      )
    );
  });

  /**
   * The room whose profiles this view shows: the room on screen, like
   * callPeerIds. Not callRoomCode - in a call in room A while looking at
   * room B, B's peers would wear A's room profiles (or, out of any call,
   * none at all).
   */
  const profileRoom = $derived(
    transportState.roomCode?.startsWith("rd2_") ? transportState.roomCode : null,
  );

  /**
   * A peer's profile for this room, when they have one there
   * (room-profile.ts). As in the chat, it is their WHOLE presentation in that
   * room: a field it lacks was cleared on purpose, not left to the main one.
   */
  function callRoomProfile(peerId: string) {
    if (!profileRoom) return undefined;
    return transportState.peerRoomProfiles.get(profileRoom)?.get(peerIdToDid(peerId) || peerId);
  }

  /** Our own profile for this room: the scoped one, or the main one. */
  const ownProfile = $derived(getScopedProfile(profileRoom));

  function getPeerLabel(peerId: string): string {
    const scoped = callRoomProfile(peerId)?.nickname;
    if (scoped) return scoped;
    const did = peerIdToDid(peerId);
    return peerNames.get(did) ?? peerNames.get(peerId) ?? peerId.slice(0, 8);
  }


  function transmissionAudience(sharerPeerId: string): {
    count: number;
    label: string;
  } {
    // Local tiles carry the DID, but viewers announce the sharer by libp2p
    // peerId - so the sharer's OWN tile looked its audience up under the
    // wrong key and always saw nobody.
    const key = sharerPeerId === selfId() ? selfPeerId() : sharerPeerId;
    const remote = [
      ...(transportState.transmissionViewers.get(key) ?? []),
    ];
    const self = transportState.watchingTransmissions.has(sharerPeerId);
    return {
      count: remote.length + (self ? 1 : 0),
      label: formatReactorNames(remote.map(getPeerLabel), self),
    };
  }

  function getPeerAvatar(peerId: string): string | null {
    const scoped = callRoomProfile(peerId);
    if (scoped) return scoped.pfpURL ?? null;
    const did = peerIdToDid(peerId);
    return peerAvatars.get(did) ?? peerAvatars.get(peerId) ?? null;
  }

  function getPeerColor(peerId: string): string | null {
    if (peerId === selfId() || peerId === selfPeerId()) {
      return ownProfile.color ?? null;
    }
    if (!displayPrefs.showPeerNicknameColors) return null;
    const scoped = callRoomProfile(peerId);
    if (scoped) return scoped.color ?? null;
    const did = peerIdToDid(peerId);
    return (
      transportState.peerColors.get(peerId) ??
      (did ? transportState.peerColors.get(did) : undefined) ??
      null
    );
  }

  // Speaker detection is driven from AppView, NOT here. A $effect in this
  // component dies with it, and this component unmounts the moment the user
  // navigates away from the call room - which is exactly when the floating
  // panel needs the speaker data. Driving it here also meant a call ended from
  // the panel never tore the analysers down, leaking the AudioContext and the
  // poll loop for the rest of the session. This component only READS
  // speakers.speaking for its rings.

  // ── Which cameras are on screen ───────────────────────────────────────────
  //
  // A remote camera is received only while something shows it (see
  // call-cameras.svelte.ts). The stage's part is every remote camera tile
  // actually on screen: not filtered away by the grid menu, not hidden
  // behind a focused share, not scrolled out of the thumbnail strip. One
  // IntersectionObserver answers all of those, and a tile the layout does
  // not render at all is simply not observed. Tiles, not <video>s: an avatar
  // tile on screen wants the camera too, the moment one is turned on.
  let cameraTileObserver: IntersectionObserver | null = null;
  const observedCameraTiles = new Map<Element, string>();

  function cameraOnScreen(node: HTMLElement, peerId: string | null) {
    let current: string | null = null;
    const start = (id: string | null) => {
      current = id;
      if (id === null) return;
      observedCameraTiles.set(node, id);
      if (typeof IntersectionObserver === "undefined") {
        stageCameraShown(node, id);
        return;
      }
      cameraTileObserver ??= new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const tilePeer = observedCameraTiles.get(entry.target);
          if (tilePeer === undefined) continue;
          if (entry.isIntersecting) stageCameraShown(entry.target, tilePeer);
          else stageCameraHidden(entry.target);
        }
      });
      cameraTileObserver.observe(node);
    };
    const end = () => {
      if (current === null) return;
      observedCameraTiles.delete(node);
      cameraTileObserver?.unobserve(node);
      stageCameraHidden(node);
      current = null;
    };
    start(peerId);
    return {
      update(id: string | null) {
        if (id === current) return;
        end();
        start(id);
      },
      destroy: end,
    };
  }

  $effect(() => () => {
    cameraTileObserver?.disconnect();
    cameraTileObserver = null;
  });

  // ── Video / Audio actions ─────────────────────────────────────────────────

  // Both actions skip update when the track is unchanged. Svelte calls an
  // action's update every time its effect re-runs, without comparing the
  // value - and `tiles` rebuilds every tile object on ANY state change (your
  // mute, anyone's mute/deafen, a track event, a profile update). Reattaching
  // srcObject for the same track tears down and re-latches the media
  // pipeline, which is the tile flicker (and the audio glitch) on every
  // mute/deafen toggle.
  function videoAction(node: HTMLVideoElement, track: MediaStreamTrack) {
    let current = track;
    node.srcObject = new MediaStream([track]);
    node.play().catch(() => {});
    return {
      update(t: MediaStreamTrack) {
        if (t === current) return;
        current = t;
        node.srcObject = new MediaStream([t]);
        node.play().catch(() => {});
      },
      destroy() {
        node.srcObject = null;
      },
    };
  }

  function audioAction(node: HTMLAudioElement, track: MediaStreamTrack) {
    let current = track;
    node.srcObject = new MediaStream([track]);
    // Volume on mount only: later changes reach mounted elements through
    // setTransmissionOutputVolume's querySelectorAll("audio[data-remote]").
    node.volume = transmissionOutputVolume;
    node.play().catch(() => {});
    return {
      update(t: MediaStreamTrack) {
        if (t === current) return;
        current = t;
        node.srcObject = new MediaStream([t]);
        node.volume = transmissionOutputVolume;
        node.play().catch(() => {});
      },
      destroy() {
        node.srcObject = null;
      },
    };
  }

  // ── Tiles ─────────────────────────────────────────────────────────────────

  const localVideoTrack = $derived(
    localCameraStream?.getVideoTracks()[0] ?? null
  );
  const localScreenTrack = $derived(
    localScreenStream?.getVideoTracks()[0] ?? null
  );

  const tiles = $derived.by<TileData[]>(() => {
    const result: TileData[] = [];
    const byPeer = new Map(participants);
    result.push({
      id: "local-camera",
      label: ownProfile.nickname || "You",
      avatarUrl: ownProfile.avatarUrl,
      isLocal: true,
      kind: "camera",
      videoTrack: localVideoTrack,
      peerId: selfId(),
      // No microphone: as silent as muted, and shown the same way.
      muted: muted || micProblem !== null,
      deafened,
    });
    for (const peerId of callPeerIds) {
      const p = byPeer.get(peerId) ?? {
        peerId,
        audioTrack: null,
        videoTrack: null,
        screenTrack: null,
        screenAudioTrack: null,
        videoStalled: false,
        screenStalled: false,
      };
      const label = getPeerLabel(peerId);
      const avatarUrl = getPeerAvatar(peerId);
      const remoteCallState = callPeerStates.get(peerId);
      result.push({
        // The one format wantedCameras reads popped-out windows back by.
        id: remoteCameraTileId(peerId),
        label,
        avatarUrl,
        isLocal: false,
        kind: "camera",
        videoTrack: p.videoTrack,
        audioTrack: p.audioTrack,
        peerId,
        muted: remoteCallState?.muted,
        deafened: remoteCallState?.deafened,
        // Not "has a track": the audio track lands at the SDP handshake,
        // seconds before any sound can cross. Same set as the sidebar badge.
        connecting: !voiceLinkState.connected.has(peerId),
        stalled: p.videoStalled,
        quality: peerQualityState.peers.get(peerId),
      });
    }
    if (localScreenTrack) {
      result.push({
        id: "local-screen",
        label: ownProfile.nickname || "You",
        avatarUrl: ownProfile.avatarUrl,
        isLocal: true,
        kind: "screen",
        videoTrack: localScreenTrack,
        peerId: selfId(),
      });
    }
    for (const p of byPeer.values()) {
      if (p.screenTrack) {
        const label = getPeerLabel(p.peerId);
        const avatarUrl = getPeerAvatar(p.peerId);
        result.push({
          id: `remote-screen-${p.peerId}`,
          label,
          avatarUrl,
          isLocal: false,
          kind: "screen",
          videoTrack: p.screenTrack,
          peerId: p.peerId,
          stalled: p.screenStalled,
        });
      }
    }
    // Pending transmission tiles - remote peers sharing their screen (opt-in)
    for (const [peerId, producerId] of pendingTransmissions) {
      const label = getPeerLabel(peerId);
      const avatarUrl = getPeerAvatar(peerId);
      result.push({
        id: `pending-tx-${peerId}`,
        label,
        avatarUrl,
        isLocal: false,
        kind: "transmission",
        videoTrack: null,
        peerId,
        isPending: true,
        producerId,
      });
    }
    // Plugin tiles: the plugin joins the grid as a "streamer". Discovery
    // derives purely from shared card state, so every client in the call
    // sees the same set. Content renders locally; joining is opt-in below.
    for (const pt of callTilesState.tiles) {
      const m = getManifest(pt.pluginId);
      result.push({
        id: `plugin-${pt.pluginId}-${pt.cardId}`,
        label: m?.name ?? pt.pluginId,
        isLocal: false,
        kind: "plugin",
        videoTrack: null,
        peerId: `plugin:${pt.pluginId}`,
        pluginId: pt.pluginId,
        cardId: pt.cardId,
        pluginRoomCode: pt.roomCode,
        pluginViewers: pt.viewers,
        pluginFocusOnJoin: pt.focusOnJoin !== false,
      });
    }
    return result;
  });

  // What plugin tiles the user opted into (click-to-join, like shares).
  let joinedPluginTiles = $state(new Set<string>());

  /** Join a plugin tile - and focus it, unless its plugin said not to. */
  function joinPluginTile(tile: TileData): void {
    joinedPluginTiles = new Set([...joinedPluginTiles, tile.id]);
    if (tile.pluginFocusOnJoin) callFocus.pinnedTileId = tile.id;
  }

  // ── Persistent plugin layer ─────────────────────────────────────────────
  // A joined plugin tile's content (a YouTube iframe) cannot survive a
  // remount, and focusing moves tiles between DOM slots - so the content
  // mounts ONCE in a floating layer over the panel and only FOLLOWS the
  // placeholder tile's geometry. Clicks pass through the layer to the
  // placeholder (click-to-primary), except on the plugin's own controls,
  // which re-enable pointer events themselves.
  const _pluginAnchors = new Map<string, HTMLElement>();
  let pluginRects = $state<TileRects>({});
  /**
   * Set while a plugin tile is joined: what re-measures the layer, and what
   * watches the placeholders' sizes. Plain, not state - the effects below
   * only poke it, and must not re-run because it was replaced.
   */
  let pluginLayout: {
    settle: SettlingMeasure;
    resize: ResizeObserver | null;
  } | null = null;

  function pluginTileAnchor(node: HTMLElement, id: string) {
    _pluginAnchors.set(id, node);
    pluginLayout?.resize?.observe(node);
    pluginLayout?.settle.poke();
    return {
      destroy() {
        if (_pluginAnchors.get(id) === node) _pluginAnchors.delete(id);
        pluginLayout?.resize?.unobserve(node);
        pluginLayout?.settle.poke();
      },
    };
  }

  // Follow the placeholders - measured when something can have moved them,
  // and for a few frames after (call-tile-rects.ts), never every frame. This
  // used to run getBoundingClientRect per tile on every animation frame for
  // as long as a plugin tile was joined. What moves a placeholder: a resize
  // of the panel or of the placeholder itself (a ResizeObserver, which also
  // fires through the panel's height transition), a scroll of the thumbnail
  // strip, and a layout change that shifts tiles without resizing them
  // (tileLayout, further down, where the layout is worked out).
  $effect(() => {
    if (joinedPluginTiles.size === 0 || !panelEl) {
      pluginRects = {};
      return;
    }
    const panelNode = panelEl;
    const measure = (): boolean => {
      const panel = panelNode.getBoundingClientRect();
      const next: TileRects = {};
      for (const id of joinedPluginTiles) {
        const el = _pluginAnchors.get(id);
        if (el && el.isConnected) {
          const r = el.getBoundingClientRect();
          next[id] = {
            x: r.left - panel.left,
            y: r.top - panel.top,
            w: r.width,
            h: r.height,
          };
        } else {
          // Placeholder filtered out of the grid: hide the content but
          // keep it MOUNTED - the party's audio keeps playing.
          next[id] = null;
        }
      }
      if (sameTileRects(pluginRects, next)) return false;
      pluginRects = next;
      return true;
    };
    const settle = new SettlingMeasure(measure);
    const resize =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => settle.poke())
        : null;
    resize?.observe(panelNode);
    for (const el of _pluginAnchors.values()) resize?.observe(el);
    const poke = () => settle.poke();
    // Capture: scroll does not bubble, and the strip is a descendant.
    panelNode.addEventListener("scroll", poke, { capture: true, passive: true });
    window.addEventListener("resize", poke);
    pluginLayout = { settle, resize };
    settle.poke();
    return () => {
      settle.stop();
      resize?.disconnect();
      panelNode.removeEventListener("scroll", poke, { capture: true });
      window.removeEventListener("resize", poke);
      pluginLayout = null;
    };
  });

  const joinedPluginTileData = $derived(
    tiles.filter((t) => t.kind === "plugin" && joinedPluginTiles.has(t.id))
  );

  // Joined ids whose card vanished (party closed, card replaced) would
  // otherwise accumulate for the life of the call and be measured on every
  // layout change above.
  $effect(() => {
    const live = new Set(
      tiles.filter((t) => t.kind === "plugin").map((t) => t.id)
    );
    if (![...joinedPluginTiles].some((id) => !live.has(id))) return;
    joinedPluginTiles = new Set(
      [...joinedPluginTiles].filter((id) => live.has(id))
    );
  });

  // The name tag paints ABOVE the plugin's own controls (it lives in the
  // placeholder, they live in the floating layer) and the two share the
  // tile's bottom edge. The tag cannot hover-hide itself - it is paint-only
  // and the controls are another subtree - so geometry decides: cursor in
  // the tile's bottom control zone means the tag steps aside.
  let panelMouse = $state<{ x: number; y: number } | null>(null);
  $effect(() => {
    const el = panelEl;
    if (!el) return;
    // rAF-coalesced: raw mousemove fires far above frame rate, and each
    // handler did a synchronous getBoundingClientRect (layout) plus a state
    // write re-evaluating chrome visibility - per EVENT, during a live call.
    let raf = 0;
    let pending: MouseEvent | null = null;
    const onMove = (e: MouseEvent) => {
      pending = e;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!pending) return;
        const r = el.getBoundingClientRect();
        panelMouse = { x: pending.clientX - r.left, y: pending.clientY - r.top };
        pending = null;
      });
    };
    const onLeave = () => {
      pending = null;
      panelMouse = null;
    };
    el.addEventListener("mousemove", onMove);
    el.addEventListener("mouseleave", onLeave);
    return () => {
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("mouseleave", onLeave);
      if (raf) cancelAnimationFrame(raf);
    };
  });

  /**
   * Is the cursor over this plugin tile?
   *
   * Geometry, not :hover, for the same reason pluginBadgeHidden is: the
   * plugin's content lives in a floating layer above the placeholder, and the
   * controls inside it re-enable pointer events. The moment the cursor
   * crosses one of those, the placeholder stops being hovered and any
   * group-hover chrome blinks out - right when the user is reaching for it.
   */
  function pluginTileHovered(id: string): boolean {
    const rect = pluginRects[id];
    const m = panelMouse;
    if (!rect || !m) return false;
    return (
      m.x >= rect.x &&
      m.x <= rect.x + rect.w &&
      m.y >= rect.y &&
      m.y <= rect.y + rect.h
    );
  }

  function pluginBadgeHidden(id: string): boolean {
    const rect = pluginRects[id];
    const m = panelMouse;
    if (!rect || !m) return false;
    return (
      m.x >= rect.x &&
      m.x <= rect.x + rect.w &&
      m.y >= rect.y + rect.h - 72 &&
      m.y <= rect.y + rect.h
    );
  }

  $effect(() => {
    // Recompute when the call room changes and when card state folds (votes,
    // queue changes). A card stored in the call room is call-tiles' own to
    // hear: the open room's message list, which this used to follow, moves
    // with every chat line - and each move re-read the call room's history.
    void cardStateTickForPlugins;
    const room = transportState.callRoomCode ?? null;
    // Who is in the call decides too: a tile goes when its owner left.
    refreshCallTiles(room, room ? callPeople(room) : undefined);
  });
  let cardStateTickForPlugins = $state(0);
  $effect(() => onCardStateChange(() => (cardStateTickForPlugins += 1)));

  const isWatchingTransmission = $derived(watchingTransmissions.size > 0);

  /** Read once: desktop vs phone does not change under a running call. */
  const canPopout = popoutSupported();

  /** Camera and screen tiles with a picture; plugin tiles come later. */
  function canPopoutTile(tile: TileData): boolean {
    return (
      canPopout &&
      (tile.kind === "camera" || tile.kind === "screen") &&
      tile.videoTrack !== null
    );
  }

  function popOut(tile: TileData): void {
    if (!openPopout(tile, tile.label)) {
      console.warn("[popout] the browser blocked the window");
    }
  }

  /** Someone else's share that we are watching - loading or live. A watched
   *  share is a "transmission" tile until its track lands, then a "screen"
   *  one; checking only the first hid its stop controls once it played. */
  function isWatchedShare(tile: TileData): boolean {
    return (
      !tile.isLocal &&
      (tile.kind === "transmission" || tile.kind === "screen") &&
      watchingTransmissions.has(tile.peerId)
    );
  }

  /**
   * The share the call-wide Stop watching acts on: the focused tile's when it
   * is one being watched, else the one started most recently - so with two
   * open, the button stops the one you are looking at, not an arbitrary one.
   */
  const currentWatched = $derived.by(() => {
    const focused = tiles.find((t) => t.id === callFocus.pinnedTileId);
    if (focused && isWatchedShare(focused)) return focused.peerId;
    return latestWatched(watchingTransmissions);
  });
  const stopWatchingLabel = $derived(
    currentWatched && watchingTransmissions.size > 1
      ? `Stop watching ${getPeerLabel(currentWatched)}`
      : "Stop watching"
  );
  function stopCurrentWatch(): void {
    stopWatchingTransmission(currentWatched ?? undefined);
  }

  const remoteAudio = $derived.by(() => {
    const tracks: Array<{ id: string; track: MediaStreamTrack }> = [];
    const seenTrackIds = new Set<string>();
    for (const p of participants.values()) {
      // VoiceTransport already renders/plays remote voice audio through Web Audio.
      // Only mount <audio> for screen-share audio tracks here.
      if (p.screenAudioTrack && !seenTrackIds.has(p.screenAudioTrack.id)) {
        seenTrackIds.add(p.screenAudioTrack.id);
        tracks.push({
          id: `${p.peerId}-screen-${p.screenAudioTrack.id}`,
          track: p.screenAudioTrack,
        });
      }
    }
    return tracks;
  });

  // ── Context menus ─────────────────────────────────────────────────────────

  /**
   * Right-click on a tile. The menu is PER STREAM: what you can do to your
   * own camera, to somebody's screen share, to an offered share you have not
   * joined, and to a plugin's tile are four different lists - and this used
   * to be one "peer menu" (message plus a volume slider) that local and
   * plugin tiles were excluded from outright, so right-clicking a
   * watch-together tile configured the whole grid instead.
   *
   * The tile id, not the tile: the rows resolve against `tiles` on every
   * read, so a menu left open while the share ends or the party closes
   * disappears with its tile instead of acting on something gone.
   */
  let tileMenu = $state<{ tileId: string; x: number; y: number } | null>(null);
  let connectionDetails = $state<{ peerId: string; name: string } | null>(null);
  /** Where your camera's picture panel is open, if it is. */
  /**
   * Where your camera's picture panel is open, if it is: the point it was
   * asked from, and whether it opens above it (from the camera button, so
   * it does not cover the button). The panel keeps itself on screen from
   * its own measured height.
   */
  let picturePanel = $state<{ x: number; y: number; above: boolean } | null>(null);

  /** Your camera is on and has picture controls to show. */
  function cameraHasPicture(): boolean {
    return (
      !!localVideoTrack &&
      localVideoTrack.readyState === "live" &&
      pictureControls(localVideoTrack).length > 0
    );
  }

  function openPicturePanel(x: number, y: number, above = false): void {
    closeMenus();
    picturePanel = { x, y, above };
  }

  // Off with the camera: there is nothing left to adjust.
  $effect(() => {
    if (!localVideoTrack) picturePanel = null;
  });
  /** Right-click on the call background: picks what the grid shows. */
  let viewMenu = $state<{ x: number; y: number } | null>(null);
  let peerVolumeSlider = $state(UNITY_STOP);
  /** Whose profile card a tile menu opened. */
  let profileCardFor = $state<{
    peerId: string;
    did: string;
    name: string;
    avatarUrl?: string;
    color?: string;
  } | null>(null);
  /** The level a person had before Mute, so Unmute brings it back. */
  const preMuteGain = new Map<string, number>();

  const peerVolumePercent = $derived(formatGain(sliderToGain(peerVolumeSlider)));

  const tileMenuTile = $derived(
    tileMenu ? (tiles.find((t) => t.id === tileMenu!.tileId) ?? null) : null
  );

  /** The open menu's plugin-declared rows, in the plugin's own order. */
  let pluginMenuItems = $state<CallTileMenuItem[]>([]);
  let pluginMenuSeq = 0;

  const tileMenuRows = $derived(
    tileMenuTile
      ? withMediaE2eeHolds(tileMenuTile, buildTileMenu(tileMenuStateFor(tileMenuTile)))
      : []
  );

  /**
   * The menu offers what the call bar offers: no turning the camera on in a
   * browser that cannot encrypt it, and no watching a share whose tile says
   * it cannot be shown.
   */
  function withMediaE2eeHolds(tile: TileData, rows: TileMenuRow[]): TileMenuRow[] {
    return rows.map((row) =>
      row.type === "item" &&
      ((row.action.kind === "toggle-camera" && cameraBlocked) ||
        (row.action.kind === "watch" && tileNotice(tile) !== null))
        ? { ...row, disabled: true }
        : row
    );
  }

  // Clamped from the ROW COUNT, so a plugin's items landing a tick after the
  // menu opened still cannot push it off the bottom edge.
  const tileMenuPos = $derived(
    tileMenu
      ? clampMenu(tileMenu.x, tileMenu.y, 224, tileMenuHeight(tileMenuRows))
      : { x: 0, y: 0 }
  );

  /** Everything the menu builder asks about one tile, read live. */
  function tileMenuStateFor(tile: TileData): TileMenuState {
    const isShare = tile.kind === "screen" || tile.kind === "transmission";
    return tileMenuState({
      kind: tile.kind,
      label: tile.label,
      isLocal: tile.isLocal,
      hasVideo: tile.videoTrack !== null,
      isPending: !!tile.isPending,
      isWatched: isWatchedShare(tile),
      isFocused: callFocus.pinnedTileId === tile.id,
      isFullscreen,
      pipSupported: browserPipSupported(),
      pipOpen: callPipPanel.browserPip,
      popoutSupported: canPopout,
      poppedOut: poppedOut.has(tile.id),
      canMessage: personActions && !tile.isLocal && !!tile.peerId,
      inPhonebook: !tile.isLocal && !!tile.peerId && isInPhonebook(tile.peerId),
      // Off the slider, which openTileMenu seeds from the live gain: it is
      // reactive, so dragging it to 0 flips the row to Unmute in place.
      peerMuted:
        tile.kind === "camera" &&
        !tile.isLocal &&
        sliderToGain(peerVolumeSlider) <= 0,
      voiceWithheld: tile.kind === "camera" && !tile.isLocal && !!tile.peerId && isVoiceWithheld(tile.peerId),
      canWithholdVoice: tile.kind === "camera" && !tile.isLocal && !!tile.peerId && canWithholdVoiceFrom(peerIdToDid(tile.peerId), selfId()),
      cameraOff,
      hasPicture: tile.kind === "camera" && tile.isLocal && cameraHasPicture(),
      micMuted: muted || micProblem !== null,
      // Screen-share audio, not the sharer's voice: it arrives as its own
      // track and plays through the audio[data-remote] elements.
      shareAudio:
        isShare &&
        !tile.isLocal &&
        !!participants.get(tile.peerId)?.screenAudioTrack,
      shareMuted: transmissionOutputVolume === 0,
      joined: joinedPluginTiles.has(tile.id),
      pluginItems: pluginMenuItems,
    });
  }

  /**
   * Keep a menu of this size inside the viewport. Every menu lives inside the
   * panel so it survives fullscreen, and a fixed child of a fullscreen
   * element still measures against the viewport - so these coordinates hold
   * either way.
   */
  function clampMenu(
    x: number,
    y: number,
    width: number,
    height: number
  ): { x: number; y: number } {
    const pad = 8;
    return {
      x: Math.max(pad, Math.min(x, window.innerWidth - width - pad)),
      y: Math.max(pad, Math.min(y, window.innerHeight - height - pad)),
    };
  }

  function openTileMenu(e: MouseEvent, tile: TileData): void {
    e.preventDefault();
    e.stopPropagation();
    // The remembered per-identity volume, so the slider is right even before
    // this peer's first track arrives.
    if (!tile.isLocal && tile.peerId && tile.kind === "camera") {
      peerVolumeSlider = gainToSlider(getVoicePeerVolume(tile.peerId));
    }
    viewMenu = null;
    pluginMenuItems = [];
    tileMenu = { tileId: tile.id, x: e.clientX, y: e.clientY };
    void loadPluginMenuItems(tile);
  }

  /**
   * A plugin's own menu rows, asked for at right-click time.
   *
   * Not cached and not pure: the plugin builds them against its current
   * state, closing over the host, which is what lets a watch-together tile
   * offer "Picture in picture" for the video only it holds a reference to.
   * The menu opens with the host's rows immediately and these append when
   * the (already loaded, since the tile is mounted) definition, card row and
   * folded state resolve. Seq-guarded: a second right-click always wins.
   */
  async function loadPluginMenuItems(tile: TileData): Promise<void> {
    const seq = ++pluginMenuSeq;
    if (tile.kind !== "plugin" || !tile.pluginId || !tile.cardId) return;
    // Opt-in first: an unjoined tile runs no plugin action.
    if (!joinedPluginTiles.has(tile.id)) return;
    const roomCode = tile.pluginRoomCode ?? "";
    try {
      const plugin = await getPlugin(tile.pluginId);
      if (!plugin?.callTileMenu) return;
      const card = await getMessage(tile.cardId);
      if (!card) return;
      const cardState = await getCardState(tile.cardId, roomCode, plugin);
      const items = plugin.callTileMenu({
        card,
        cardState,
        host: makeHostApi(tile.pluginId, roomCode),
        joined: true,
      });
      if (seq !== pluginMenuSeq) return;
      pluginMenuItems = (Array.isArray(items) ? items : []).filter(
        (item) =>
          !!item &&
          typeof item.label === "string" &&
          typeof item.run === "function"
      );
    } catch (err) {
      // A broken hook loses its rows, never the host's.
      console.warn("[plugins] call tile menu failed:", err);
    }
  }

  /**
   * Run one row of the tile menu.
   *
   * Every branch is an existing store action - the menu is a second surface
   * for controls the tile overlay already has, plus the ones it had no room
   * for. The menu closes first, and the action runs in the SAME task as the
   * click, because picture-in-picture needs the user gesture.
   */
  async function runTileAction(
    tile: TileData,
    action: TileMenuAction
  ): Promise<void> {
    const item =
      action.kind === "plugin" ? pluginMenuItems[action.index] : undefined;
    // Where the menu was, for a panel it opens in its place.
    const at = tileMenu ? { x: tileMenu.x, y: tileMenu.y } : null;
    closeMenus();
    switch (action.kind) {
      case "connection-details":
        if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
        connectionDetails = { peerId: tile.peerId, name: tile.label };
        break;
      case "focus":
        pinTile(tile.id);
        break;
      case "unfocus":
        callFocus.pinnedTileId = null;
        break;
      case "pip":
        // Pin first: the browser's window follows the spotlight, which is
        // the recipe the per-share overlay button already uses.
        callFocus.pinnedTileId = tile.id;
        await enterBrowserPip(() => void requestReturnToCall());
        break;
      case "exit-pip":
        await exitBrowserPip();
        break;
      case "popout":
        // Before any await: the popup needs this click's gesture.
        popOut(tile);
        break;
      case "popin":
        closePopout(tile.id);
        break;
      case "fullscreen":
      case "exit-fullscreen":
        toggleFullscreen();
        break;
      case "message":
        // The floating panel, not the chat pane: pointing the pane at the DM
        // unmounts this stage - it is gated on the pane showing the call's
        // room - and the pane filters by the room the VIEW is on, so the DM
        // rendered as an empty conversation you could send into but never see.
        if (tile.peerId) await openDmPanel(tile.peerId);
        break;
      case "profile":
        if (!tile.peerId) break;
        // The card is a dialog portalled to the body, which a fullscreen
        // panel does not show.
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
        profileCardFor = {
          peerId: tile.peerId,
          did: peerIdToDid(tile.peerId),
          name: tile.label,
          avatarUrl: tile.avatarUrl ?? getPeerAvatar(tile.peerId) ?? undefined,
          color: getPeerColor(tile.peerId) ?? undefined,
        };
        break;
      case "add-phonebook":
      case "remove-phonebook":
        if (tile.peerId) await togglePhonebook(tile.peerId);
        break;
      case "mute-peer":
        if (tile.peerId) {
          const gain = getVoicePeerVolume(tile.peerId);
          if (gain > 0) preMuteGain.set(tile.peerId, gain);
          setVoicePeerVolume(tile.peerId, 0);
        }
        break;
      case "unmute-peer":
        if (tile.peerId) {
          setVoicePeerVolume(tile.peerId, preMuteGain.get(tile.peerId) ?? 1);
        }
        break;
      case "withhold-voice":
        if (tile.peerId) setVoiceWithheld(tile.peerId, true);
        break;
      case "send-voice":
        if (tile.peerId) setVoiceWithheld(tile.peerId, false);
        break;
      case "watch":
        if (tile.producerId) watchTransmission(tile.peerId, tile.producerId);
        break;
      case "stop-watching":
        stopWatchingTransmission(tile.peerId);
        break;
      case "stop-sharing":
        await stopScreenShare();
        break;
      case "toggle-camera":
        cameraOnPressed();
        break;
      case "camera-picture":
        if (at) openPicturePanel(at.x, at.y);
        break;
      case "toggle-mic":
        await toggleMute();
        break;
      case "mute-share":
        muteTransmission();
        break;
      case "unmute-share":
        unmuteTransmission();
        break;
      case "join-plugin":
        joinPluginTile(tile);
        break;
      case "leave-plugin":
        joinedPluginTiles = new Set(
          [...joinedPluginTiles].filter((id) => id !== tile.id)
        );
        break;
      case "plugin":
        try {
          await item?.run();
        } catch (err) {
          console.warn("[plugins] call tile menu item failed:", err);
        }
        break;
    }
  }

  let layoutMenuAnchor: HTMLButtonElement | null = null;
  function mountLayoutMenu(node: HTMLElement) {
    const position = () => {
      if (!node.isConnected || !viewMenu) return;
      const rect = layoutMenuAnchor?.getBoundingClientRect();
      const pos = clampMenu(
        rect ? rect.right - node.offsetWidth : viewMenu.x,
        rect ? isSmallScreen ? rect.bottom + 8 : rect.top - node.offsetHeight - 8 : viewMenu.y,
        node.offsetWidth, node.offsetHeight,
      );
      node.style.left = `${pos.x}px`;
      node.style.top = `${pos.y}px`;
    };
    const observer = new ResizeObserver(position);
    observer.observe(node);
    window.addEventListener("resize", position);
    queueMicrotask(() => {
      position();
      node.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
    });
    return { destroy() { observer.disconnect(); window.removeEventListener("resize", position); } };
  }

  function openViewMenu(e: MouseEvent): void {
    e.preventDefault();
    layoutMenuAnchor = null;
    tileMenu = null;
    viewMenu = clampMenu(e.clientX, e.clientY, 340, Math.min(660, window.innerHeight - 16));
  }

  /** Right-click on the camera button: its picture, while it is on. */
  function onCameraButtonMenu(e: MouseEvent): void {
    if (!cameraHasPicture()) return;
    e.preventDefault();
    e.stopPropagation();
    // Above the button itself, not the point clicked, so none of it is covered.
    const top = (e.currentTarget as HTMLElement).getBoundingClientRect().top;
    openPicturePanel(e.clientX, top, true);
  }

  function closeMenus(): void {
    tileMenu = null;
    viewMenu = null;
    pluginMenuItems = [];
  }

  async function togglePhonebook(peerId: string): Promise<void> {
    if (isInPhonebook(peerId)) await removeFromPhonebook(peerId);
    else await addToPhonebook(peerId);
    await refreshPhonebook();
  }

  /** The volume to come back to on unmute, kept as a drag or key press starts. */
  function rememberPeerVolume(): void {
    const peerId = tileMenuTile?.peerId;
    if (!peerId) return;
    const gain = getVoicePeerVolume(peerId);
    if (gain > 0) preMuteGain.set(peerId, gain);
  }

  function onPeerVolume(value: number): void {
    peerVolumeSlider = value;
    const peerId = tileMenuTile?.peerId;
    if (peerId) setVoicePeerVolume(peerId, sliderToGain(value));
  }

  /** Which lucide glyph a menu row's icon key names. */
  const TILE_MENU_ICONS: Record<TileMenuIcon, typeof Pin> = {
    connection: Workflow,
    pin: Pin,
    "pin-off": PinOff,
    pip: PictureInPicture2,
    popout: SquareArrowOutUpRight,
    popin: SquareArrowDownLeft,
    fullscreen: Maximize,
    "fullscreen-exit": Minimize,
    message: MessageCircle,
    watch: Eye,
    "stop-watching": Radio,
    "screen-off": MonitorOff,
    camera: Camera,
    "camera-off": CameraOff,
    picture: SunMedium,
    mic: Mic,
    "mic-off": MicOff,
    volume: Volume2,
    "volume-off": VolumeX,
    user: UserIcon,
    "user-plus": UserPlus,
    "user-minus": UserRoundMinus,
    join: LogIn,
    leave: CopyX,
    plugin: Puzzle,
  };


  // Filters are literal: hiding everything leaves the always-visible Layout
  // button available, rather than silently showing people again.
  const visibleTiles = $derived(filterCallTiles(tiles, callLayoutPrefs));

  /**
   * The height the window really has right now.
   *
   * The stage used to be sized in `vh`, which on a phone is the LARGE
   * viewport: it does not shrink when the URL bar slides in and it knows
   * nothing at all about the software keyboard. A stage asking for 45% of a
   * viewport 15% taller than the screen took 52% of the screen, and the
   * composer below it went off the bottom edge. visualViewport is the only
   * number that describes the box the tiles actually have to fit in, less
   * any zoom.
   *
   * Zero until the first read, and the dvh classes below cover that frame and
   * any browser without visualViewport.
   */
  let viewportPx = $state(0);

  $effect(() => {
    if (typeof window === "undefined") return;
    const vv = window.visualViewport;
    const read = () => {
      viewportPx = visibleHeight();
    };
    read();
    if (!vv) {
      window.addEventListener("resize", read);
      return () => window.removeEventListener("resize", read);
    }
    vv.addEventListener("resize", read);
    vv.addEventListener("scroll", read);
    return () => {
      vv.removeEventListener("resize", read);
      vv.removeEventListener("scroll", read);
    };
  });

  /** The share of the window this stage wants, stacked above the chat. */
  const rowFraction = $derived.by(() => {
    // ~20% more height without going fullscreen.
    if (watchingFocused) return 0.54;
    const n = visibleTiles.length;
    const cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
    const rows = Math.ceil(n / cols);
    return rows <= 1 ? 0.35 : 0.45;
  });

  // The class is the fallback for the frame before the first measurement;
  // panelSizeStyle below is the real answer and overrides it.
  const rowClass = $derived(
    rowFraction === 0.54
      ? "h-[54dvh]"
      : rowFraction === 0.35
        ? "h-[35dvh]"
        : "h-[45dvh]"
  );

  // ── Dragged height (stacked) ──────────────────────────────────────────────
  //
  // The line under the stage can be dragged (SplitHandle). Once it has been,
  // the stage keeps that share of the window whatever its tiles do; until
  // then, or after a reset, rowFraction above sizes it. The defaults are
  // magnetic (call-split.ts), and letting go on the automatic one hands the
  // sizing back rather than freezing today's number.

  /** One tile row plus the docked controls. */
  const STAGE_MIN_PX = 200;
  /** The chat header, the composer and a few messages. */
  const CHAT_MIN_PX = 260;
  const STAGE_DEFAULTS = [0.35, 0.45, 0.54];

  let stageDragPx = $state<number | null>(null);
  let stageSnap = $state<number | null>(null);
  let stageDragFrom = 0;

  const stageAutoPx = $derived(Math.round(viewportPx * rowFraction));
  const stageBounds = $derived({
    min: STAGE_MIN_PX,
    max: viewportPx - CHAT_MIN_PX,
    snaps: STAGE_DEFAULTS.map((f) => Math.round(viewportPx * f)),
  });
  const stagePx = $derived.by(() => {
    if (stageDragPx !== null) return stageDragPx;
    const chosen = displayPrefs.callStageHeight;
    if (chosen === null) return stageAutoPx;
    // Re-clamped against today's window: a share picked on a tall monitor
    // must still leave the chat its composer on a laptop.
    return resolveSplit(chosen * viewportPx, { ...stageBounds, snaps: [] }).px;
  });

  function stageDragStart(): void {
    stageDragFrom = stagePx;
    stageDragPx = stagePx;
  }

  function stageDragMove(delta: number): void {
    const at = resolveSplit(stageDragFrom + delta, stageBounds);
    stageDragPx = at.px;
    stageSnap = at.snap;
  }

  function stageDragEnd(): void {
    if (stageDragPx === null) return;
    setCallStageHeight(
      stageSnap !== null && stageSnap === stageAutoPx ? null : stageDragPx / viewportPx
    );
    stageDragPx = null;
    stageSnap = null;
  }

  function stageStep(direction: -1 | 1): void {
    const at = resolveSplit(stagePx + direction * viewportPx * 0.05, {
      ...stageBounds,
      snaps: [],
    });
    setCallStageHeight(at.px / viewportPx);
  }

  const showStageHandle = $derived.by(() => !beside && !isFullscreen && viewportPx > 0);

  // rowClass is window-height based and only means anything stacked. Beside
  // the chat the panel just fills its row. The height eases between sizes -
  // a fresh tile row, a reset, a snap - and follows the pointer almost
  // directly while dragged.
  const panelSizeClass = $derived.by(() => {
    if (isFullscreen) return "h-dvh";
    if (beside) return "min-h-0 flex-1";
    return `shrink-0 border-b border-border ${rowClass} transition-[height] ease-out motion-reduce:transition-none ${
      stageDragPx !== null ? "duration-75" : "duration-200"
    }`;
  });

  const panelSizeStyle = $derived.by(() => {
    if (beside || !viewportPx) return "";
    if (isFullscreen) return `height:${viewportPx}px`;
    return `height:${stagePx}px`;
  });

  // ── Focus ─────────────────────────────────────────────────────────────────

  // Pin state is in callFocus store so it survives navigation away from the
  // call room. The stage reads callFocus.pinnedTileId to determine what to focus.
  let stageSpeaker = $state<string | null>(null);
  let isSmallScreen = $state(false);
  // Use the existing speaker hold/takeover rule, but cameras only: Spotlight
  // means the speaker, not the PiP rule's implicit screen-share priority.
  $effect(() => {
    const tick = () => {
      stageSpeaker = spotlight(visibleTiles.filter((t) => t.kind === "camera"), null, null, speakers, untrack(() => stageSpeaker), performance.now());
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  });
  const layoutGroups = $derived(callLayoutGroups(visibleTiles, callLayoutPrefs, callFocus.pinnedTileId, stageSpeaker, speakers.speaking));
  const focusedTile = $derived(layoutGroups.grid ? null : layoutGroups.main[0] ?? null);
  // Presentations get a taller band above chat; beside chat already fills
  // the available height. Only fullscreen uses auto-hiding controls now.
  const watchingFocused = $derived(!!focusedTile && !beside);
  const thumbnailTiles = $derived(layoutGroups.strip);
  let tileAreaWidth = $state(0);
  let tileAreaHeight = $state(0);
  let stripDragPx = $state<number | null>(null);
  let stripDragFrom = 0;
  const stripGeometry = $derived(cameraStripGeometry(tileAreaWidth, tileAreaHeight, { ...callLayoutPrefs, stripPx: stripDragPx ?? callLayoutPrefs.stripPx }, thumbnailTiles.length, isSmallScreen));
  const mainRects = $derived.by(() => {
    const rects = callGridRects(layoutGroups.main.length, layoutGroups.grid ? tileAreaWidth : stripGeometry.mainW, layoutGroups.grid ? tileAreaHeight : stripGeometry.mainH);
    // Below a top strip, not under it (see the same offset in the PiP layout).
    const offset = layoutGroups.grid ? 0 : stripGeometry.mainY;
    return offset ? rects.map((rect) => ({ ...rect, y: rect.y + offset })) : rects;
  });
  let stripSlots = $state.raw(createCameraStripState());
  $effect(() => {
    stripSlots = selectCameraStrip(untrack(() => stripSlots), thumbnailTiles, stripGeometry.shown, speakers.speaking, speakers.lastSpokeAt);
  });
  const shownThumbnails = $derived(stripSlots.ids.flatMap((id) => thumbnailTiles.find((tile) => tile.id === id) ?? []));
  function pinTile(id: string): void {
    callFocus.pinnedTileId = id;
    if (callLayoutPrefs.layout === "grid") setCallLayoutPrefs({ layout: "spotlight" });
  }
  function resizeStrip(px: number): number {
    return Math.max(64, Math.min(480, (stripGeometry.side ? tileAreaWidth : tileAreaHeight) * 0.45, px));
  }

  // Clear the pin if the pinned tile disappears (peer leaves, share ends).
  // This effect survives navigation away from the call room because the pin
  // is in the callFocus store, not this component.
  $effect(() => {
    autofocusEffect(tiles.map((t) => t.id));
  });

  // ── Controls auto-hide ────────────────────────────────────────────────────

  let controlsVisible = $state(true);
  let panelEl = $state<HTMLDivElement | null>(null);
  let isFullscreen = $state(false);
  let hoveringControls = $state(false);
  /**
   * A finger, not a mouse.
   *
   * The small-screen control bar below is sized for touch outright, because
   * it only ever renders on a phone. This branch also runs on a touch tablet
   * in landscape, where mouse-sized buttons are the wrong answer, and no
   * width breakpoint can tell one of those from a laptop.
   */
  let coarsePointer = $state(false);
  let showTransmissionVolume = $state(false);
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let adjustingTransmissionVolume = $state(false);
  let transmissionVolumeSettleTimer: ReturnType<typeof setTimeout> | null =
    null;

  // The mockup reserves a real control bar, even during a presentation.
  // Fullscreen keeps the existing immersive/auto-hide behaviour.
  const dockedControls = $derived(!isFullscreen);

  // A tile can move without anything changing size: a tile joining or
  // leaving ahead of it in the grid, a focus moving it to the main slot or
  // into the strip, the controls docking. Each of those is state, so the
  // plugin layer is re-measured whenever it changes (see the persistent
  // plugin layer above). Keyed on the layout itself, as a string, not on
  // the tile objects: those are rebuilt on any mute or quality verdict,
  // which moves nothing.
  const tileLayout = $derived(
    [
      visibleTiles.map((t) => t.id).join(","),
      focusedTile?.id ?? "",
      thumbnailTiles.map((t) => t.id).join(","),
      dockedControls,
      isFullscreen,
      callLayoutPrefs.strip,
      callLayoutPrefs.size,
      stripDragPx,
      callLayoutPrefs.stripPx,
      layoutGroups.main.map((t) => t.id).join(","),
    ].join("|")
  );
  $effect(() => {
    void tileLayout;
    pluginLayout?.settle.poke();
  });

  $effect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 639px)");
    const pointer = window.matchMedia("(pointer: coarse)");
    const update = () => {
      isSmallScreen = media.matches;
      coarsePointer = pointer.matches;
    };
    update();
    media.addEventListener("change", update);
    pointer.addEventListener("change", update);
    return () => {
      media.removeEventListener("change", update);
      pointer.removeEventListener("change", update);
    };
  });

  /**
   * iOS Safari has no getDisplayMedia at all. The button rendered there
   * anyway and only failed after the tap, as an error banner - a control
   * that cannot work should not be offered in the first place.
   */
  const canScreenShare =
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getDisplayMedia === "function";

  /**
   * Encrypted video (call-media-e2ee.ts). In "unsupported" this browser can
   * neither encrypt nor decrypt frames, so starting a camera or a share
   * cannot work: the buttons say why instead of failing after the tap.
   * Stopping one stays possible, so only the "turn on" side is held.
   */
  const mediaE2eeMode = $derived(transportState.mediaE2ee.mode);
  const videoBlocked = $derived(videoUnavailable(mediaE2eeMode));
  const cameraBlocked = $derived(videoBlocked && cameraOff);
  const shareBlocked = $derived(videoBlocked && !screenSharing);
  const uid = $props.id();
  const videoBlockedId = `${uid}-video-blocked`;

  /** What a remote camera or share tile says about its encryption, if anything. */
  function tileNotice(tile: TileData): TileMediaNotice | null {
    if (tile.isLocal || tile.kind === "plugin") return null;
    return tileMediaNotice(
      mediaE2eeMode,
      transportState.mediaE2ee.peers.get(tile.peerId),
      tileMediaKind(tile.kind)
    );
  }

  /**
   * Say what the tap is about to do BEFORE the browser asks.
   *
   * The permission prompt has to hang off a user gesture, and the join
   * button is that gesture - so the explanation belongs beside the button,
   * not in a dialog in front of it, which would be a second tap for one
   * decision. Hidden once the browser reports the microphone as already
   * granted; a browser with no Permissions API (or no "microphone" name,
   * which is Firefox) leaves it showing, and one honest sentence is a
   * cheaper mistake than a prompt out of nowhere.
   */
  let micPermission = $state<"granted" | "unknown">("unknown");

  $effect(() => {
    if (typeof navigator === "undefined" || !navigator.permissions) return;
    navigator.permissions
      .query({ name: "microphone" as PermissionName })
      .then((status) => {
        micPermission = status.state === "granted" ? "granted" : "unknown";
      })
      .catch(() => {
        micPermission = "unknown";
      });
  });

  /** 44px is the smallest box a finger reliably hits. See coarsePointer. */
  const ctrlSize = $derived(
    "h-11 w-11"
  );

  $effect(() => {
    if (!isWatchingTransmission) showTransmissionVolume = false;
  });

  // The volume popover closes like the peer menu: Escape or a click
  // anywhere outside its own controls.
  $effect(() => {
    if (!showTransmissionVolume) return;
    const close = (e: Event) => {
      if (
        e instanceof KeyboardEvent
          ? e.key === "Escape"
          : !(e.target as HTMLElement | null)?.closest?.(
              "[data-transmission-volume]"
            )
      ) {
        showTransmissionVolume = false;
      }
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", close);
    };
  });

  function clearTimer() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function clearTransmissionVolumeSettleTimer() {
    if (transmissionVolumeSettleTimer) {
      clearTimeout(transmissionVolumeSettleTimer);
      transmissionVolumeSettleTimer = null;
    }
  }

  function startHideTimer() {
    if (dockedControls) return;
    clearTimer();
    hideTimer = setTimeout(
      () => {
        if (adjustingTransmissionVolume) {
          startHideTimer();
          return;
        }
        if (isSmallScreen || !hoveringControls) controlsVisible = false;
      },
      isSmallScreen ? 1200 : 1800
    );
  }

  function showControls() {
    controlsVisible = true;
    clearTimer();
  }

  function handleTransmissionVolumeChange(v: number) {
    adjustingTransmissionVolume = true;
    showControls();
    setTransmissionOutputVolume?.(v);
    clearTransmissionVolumeSettleTimer();
    transmissionVolumeSettleTimer = setTimeout(() => {
      adjustingTransmissionVolume = false;
      if (!dockedControls) startHideTimer();
    }, 500);
  }

  $effect(() => {
    const el = panelEl;
    if (!el) return;
    const onFsChange = () => {
      isFullscreen = document.fullscreenElement === el;
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  });

  $effect(() => {
    const el = panelEl;
    if (!el) return;

    if (dockedControls) {
      showControls();
      clearTimer();
      return;
    }

    const onMove = () => {
      showControls();
      startHideTimer();
    };
    const onPointerDown = () => {
      showControls();
      startHideTimer();
    };
    const onLeave = () => {
      controlsVisible = false;
      clearTimer();
    };

    el.addEventListener("mousemove", onMove);
    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("mouseleave", onLeave);
    startHideTimer();

    return () => {
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("mouseleave", onLeave);
      clearTimer();
      clearTransmissionVolumeSettleTimer();
    };
  });

  function toggleFullscreen() {
    if (!panelEl) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else panelEl.requestFullscreen().catch(() => {});
  }

  const headerBtn =
    "flex h-8 w-8 sm:h-10 sm:w-10 items-center justify-center rounded-lg bg-zinc-900 transition-all duration-200 hover:scale-105 cursor-pointer";

  /**
   * The tile the header's pop out acts on: the spotlight, the same one
   * picture in picture floats - the focused tile when there is one.
   */
  const spotlightStageTile = $derived(
    tiles.find((t) => t.id === spotlightStore.spotlightTileId) ?? null
  );
  const spotlightPopped = $derived(
    !!spotlightStageTile && poppedOut.has(spotlightStageTile.id)
  );
  const spotlightPoppable = $derived(
    !!spotlightStageTile && canPopoutTile(spotlightStageTile)
  );

  function toggleSpotlightPopout(): void {
    const tile = spotlightStageTile;
    if (!tile) return;
    if (poppedOut.has(tile.id)) closePopout(tile.id);
    else popOut(tile);
  }

  // The stage's PiP button: works whatever the automatic setting says
  // (toggleCallPip). Clicking the picture leads back here once you have left
  // the call's view; while on it there is nowhere to go.
  function toggleStagePip(): void {
    void toggleCallPip({
      onReturn: () => {
        if (transportState.uiRoomCode !== transportState.callRoomCode) requestReturnToCall();
      },
      onCallView: true,
      notify: (message) => _transport.announce({ type: "app-warning", message }),
    });
  }

  // ── Visibility conditions ─────────────────────────────────────────────────

  // Every avatar currently on screen gets its average colour resolved once.
  // Priming from an effect rather than from the template on demand: the
  // template runs during render, and seeding a cache there is a state write
  // mid-render.
  $effect(() => {
    // Off means no decode at all, not a decode whose result is thrown away.
    if (!displayPrefs.avatarTint) return;
    for (const t of tiles) if (t.avatarUrl) primeGlow(t.avatarUrl);
    for (const peerId of callPeerIds) {
      const avatar = getPeerAvatar(peerId);
      if (avatar) primeGlow(avatar);
    }
  });

  // inCall is global. In a call in room A while looking at room B, where a
  // friend has started one, B used to render the full stage - your own tile,
  // theirs pulsing "connecting" to a call you were never part of.
  const inThisCall = $derived(
    inCall && transportState.callRoomCode === transportState.roomCode
  );
  const inOtherCall = $derived(inCall && !inThisCall);
  const nobodyInCall = $derived(callPeerIds.size === 0 && !inThisCall);
  const othersInCallNotUs = $derived(callPeerIds.size > 0 && !inThisCall);

  // joinCall is a no-op while any call is up, so moving to this room's call
  // means leaving the other one first.
  function joinThisCall(): void {
    if (inOtherCall) leaveCall();
    void joinCall();
  }
</script>

{#snippet layoutButton()}
  <button type="button" class="call-layout-button" aria-label="Layout" aria-haspopup="dialog" aria-expanded={!!viewMenu}
    onclick={(event) => {
      event.stopPropagation();
      if (viewMenu) { viewMenu = null; return; }
      layoutMenuAnchor = event.currentTarget;
      const rect = event.currentTarget.getBoundingClientRect();
      tileMenu = null;
      viewMenu = clampMenu(rect.right - 340, isSmallScreen ? rect.bottom + 8 : rect.top - Math.min(660, window.innerHeight - 16) - 8, 340, Math.min(660, window.innerHeight - 16));
    }}>
    <Columns2 class="size-4" /> <span>Layout</span>
    {#if !isSmallScreen}<span class="text-zinc-400">{callLayoutPrefs.layout === "auto" ? "Auto" : callLayoutPrefs.layout === "grid" ? "Grid" : "Spotlight"}</span>{/if}
  </button>
{/snippet}

<!-- Who is in the call and, when video is end-to-end encrypted, a lock
     before the count that says so on hover or focus: quiet, never a panel
     of its own. -->
{#snippet callDetails()}
  <span class="flex min-w-0 items-center gap-1.5">
    {#if mediaE2eeMode === "enforce"}
      <Tip text={VIDEO_ENCRYPTED_TIP}>
        {#snippet children(props)}
          <span {...props} class="inline-flex cursor-help items-center">
            <!-- Up a pixel: centred in the line its base sits under the digits. -->
            <Lock class="size-3 shrink-0 -translate-y-px" aria-hidden="true" />
            <span class="sr-only">{VIDEO_ENCRYPTED_LABEL}</span>
          </span>
        {/snippet}
      </Tip>
    {/if}
    <span>{callPeerIds.size + 1} in call</span>
  </span>
{/snippet}

<!-- What the stage does with the spotlight: from the right, fullscreen, pop
     out, picture in picture. Over the stage's top-right corner, or in the bar
     on a phone, whose Layout button has that corner. -->
{#snippet stageButtons(button: string, icon: string)}
  <!-- Always offered: the browser's own window where there is one, the
       in-app panel where not (Firefox), so it never depends on the setting. -->
  <Tip text={callPipOpen() ? "Exit picture in picture" : "Picture in picture"}>
    {#snippet children(props)}
      <button
        {...props}
        type="button"
        onclick={toggleStagePip}
        aria-label={callPipOpen() ? "Exit picture in picture" : "Picture in picture"}
        class="{button} {callPipOpen() ? 'text-primary' : 'text-zinc-300'}"
      >
        <PictureInPicture2 class={icon} />
      </button>
    {/snippet}
  </Tip>
  {#if spotlightPopped || spotlightPoppable}
    <Tip text={spotlightPopped ? "Bring back into the call" : "Pop out"}>
      {#snippet children(props)}
        <button
          {...props}
          type="button"
          onclick={toggleSpotlightPopout}
          aria-label={spotlightPopped
            ? "Bring back into the call"
            : `Pop out ${spotlightStageTile?.label ?? ""}`.trim()}
          class="{button} {spotlightPopped ? 'text-primary' : 'text-zinc-300'}"
        >
          {#if spotlightPopped}
            <SquareArrowDownLeft class={icon} />
          {:else}
            <SquareArrowOutUpRight class={icon} />
          {/if}
        </button>
      {/snippet}
    </Tip>
  {/if}
  <Tip text={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}>
    {#snippet children(props)}
      <button
        {...props}
        type="button"
        onclick={toggleFullscreen}
        aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
        class="{button} text-zinc-300"
      >
        {#if isFullscreen}
          <Minimize class={icon} />
        {:else}
          <Maximize class={icon} />
        {/if}
      </button>
    {/snippet}
  </Tip>
{/snippet}

<!-- ── CallTile snippet ── -->
{#snippet callTile(
  tile: TileData,
  isFocused: boolean,
  isSpeaking: boolean,
  isOnlyOne: boolean,
  compact: boolean,
  onFocus: () => void,
  onUnfocus: () => void
)}
  {@const hasVideo = tile.videoTrack !== null}
  {@const isPendingTx = tile.kind === "transmission" && tile.isPending}
  {@const notice = tileNotice(tile)}
  {@const showVideo = hasVideo && !notice}
  {@const noticeId = `${uid}-${tile.id}-e2ee`}
  {@const isPoppedOut = poppedOut.has(tile.id)}
  {@const tileColor = getPeerColor(tile.peerId)}
  {#if tile.kind === "plugin" && joinedPluginTiles.has(tile.id)}
    <!-- A DIV, not the button every other tile is: the plugin renders its
         own interactive controls and interactive content nested in a button
         is both invalid and unusable. Clicking the tile itself behaves like
         every other tile - toggle primary - and the plugin's real controls
         stop propagation so they never trigger it. -->
    <div
      data-plugin-tile={tile.id}
      use:pluginTileAnchor={tile.id}
      role="button"
      tabindex={0}
      aria-label={isFocused ? "Minimize tile" : `Focus ${tile.label}`}
      oncontextmenu={(e) => openTileMenu(e, tile)}
      onclick={() => {
        if (isOnlyOne) return;
        if (isFocused) onUnfocus();
        else onFocus();
      }}
      onkeydown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        if (isOnlyOne) return;
        if (isFocused) onUnfocus();
        else onFocus();
      }}
      class="group relative flex cursor-pointer items-center justify-center overflow-hidden rounded-lg bg-black {isFocused
        ? 'w-full h-full'
        : ''} {compact ? 'aspect-video' : ''}"
    >
      <!-- Content lives in the persistent layer; this is only the anchor
           the layer follows, plus the chrome painted above it. -->
      <!-- Focused, the tile owns the stage's top-left corner, where the
           grid menu button sits when shown: Leave moves to its right. -->
      <!-- "Leave", not "Stop watching": the same word for every plugin, and
           the mirror of the "Join {tile.label}" affordance this tile replaced.
           A plugin is not always something you watch - a party is something
           you are in. Hidden until the cursor is on the tile so it does not
           sit over the plugin's own content the whole call - except on a
           touch screen, where there is no cursor to reveal it with and a
           hidden control is simply an unreachable one. -->
      <Tip text="Leave {tile.label}">
        {#snippet children(props)}
          <button
            {...props}
            type="button"
            onclick={(event) => {
              event.stopPropagation();
              joinedPluginTiles = new Set(
                [...joinedPluginTiles].filter((id) => id !== tile.id)
              );
            }}
            aria-label="Leave {tile.label}"
            class="absolute left-1.5 top-1.5 z-30 flex size-8 items-center justify-center rounded-lg bg-red-500/30 text-red-300 ring-1 ring-red-500/60 transition-opacity hover:bg-red-500/45 focus-visible:pointer-events-auto focus-visible:opacity-100 {isSmallScreen ||
            pluginTileHovered(tile.id)
              ? ''
              : 'pointer-events-none opacity-0'}"
          >
            <CopyX class="size-4" />
          </button>
        {/snippet}
      </Tip>
      <div
        class="absolute bottom-1.5 left-1.5 z-30 flex h-5 items-center gap-1 rounded bg-black/60 px-1.5 pointer-events-none transition-opacity {pluginBadgeHidden(
          tile.id
        )
          ? 'opacity-0'
          : ''}"
      >
        <Puzzle class="size-3 text-white" />
        <span class="initial text-xs text-white font-mono"
          >{tile.label}</span
        >
      </div>
      {#if tile.pluginViewers?.length}
        <!-- Same audience chip, same corner as transmissions. -->
        <Tip text={(tile.pluginViewers ?? []).join(", ")}>
          {#snippet children(props)}
            <div
              {...props}
              class="absolute top-1.5 right-1.5 z-30 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-mono text-white"
            >
              <Eye class="size-3" />
              {(tile.pluginViewers ?? []).length}
            </div>
          {/snippet}
        </Tip>
      {/if}
    </div>
  {:else if tile.kind === "plugin"}
    <!-- Not joined yet. The tile itself is inert - only the join button takes
         a click. As one big button, any stray click anywhere in the tile
         opted you into loading a plugin's content, which is the one thing
         opt-in exists to prevent. -->
    <div
      role="none"
      oncontextmenu={(e) => openTileMenu(e, tile)}
      class="relative flex items-center justify-center overflow-hidden rounded-lg bg-muted/30 {isFocused
        ? 'w-full h-full'
        : ''} {compact ? 'aspect-video' : ''}"
    >
      {#if tile.pluginViewers?.length}
        <Tip text={(tile.pluginViewers ?? []).join(", ")}>
          {#snippet children(props)}
            <div
              {...props}
              class="absolute top-1.5 right-1.5 z-10 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-mono text-white"
            >
              <Eye class="size-3" />
              {(tile.pluginViewers ?? []).length}
            </div>
          {/snippet}
        </Tip>
      {/if}
      <div class="flex flex-col items-center gap-2">
        <PluginIcon
          icon={getManifest(tile.pluginId ?? "")?.icon ?? "lucide:unplug"}
          class="size-8 text-primary"
        />
        <button
          type="button"
          onclick={() => joinPluginTile(tile)}
          class="cursor-pointer rounded-full border border-border bg-background/95 px-3 py-1.5 text-xs font-mono text-foreground shadow-sm transition-all hover:border-primary/50 hover:shadow-md"
        >
          Join {tile.label}
        </button>
      </div>
    </div>
  {:else}
  <!-- A wrapper so controls can sit BESIDE the tile rather than inside it
       (a button nested in a button is invalid HTML). The layout classes
       live on the wrapper; the button fills it. -->
  <div
    role="none"
    oncontextmenu={(e) => openTileMenu(e, tile)}
    use:cameraOnScreen={tile.kind === "camera" && !tile.isLocal
      ? tile.peerId
      : null}
    class="relative {isFocused ? 'w-full h-full' : ''} {compact
      ? 'aspect-video'
      : ''}"
  >
  <button
    type="button"
    class="call-tile group relative flex h-full w-full items-center justify-center overflow-hidden rounded-lg bg-muted/30 cursor-pointer transition-shadow duration-200
      {tile.connecting ? 'connecting-wave' : ''}
      {isSpeaking
        ? 'ring-2 ring-primary shadow-[0_0_8px_rgba(0,255,136,0.4)]'
      : tile.quality === 'failed'
        ? 'ring-2 ring-red-500/80'
        : tile.quality === 'degraded'
          ? 'ring-2 ring-amber-500/70'
          : ''}
      {isPendingTx && !notice ? 'ring-1 ring-primary/40 hover:ring-primary/80' : ''}"
    onclick={() => {
      if (isPendingTx) {
        // Join this transmission (opt-in). Not one that cannot be shown:
        // the tile says why, and watching would only wait on nothing.
        if (tile.producerId && !notice) {
          watchTransmission(tile.peerId, tile.producerId);
        }
        return;
      }
      // A popped-out tile clicks like any other: focus and unfocus. It used
      // to bring its window forward instead, which left no way to unfocus it
      // but the right-click menu.
      if (isOnlyOne) return;
      if (isFocused) onUnfocus();
      else onFocus();
    }}
    aria-label={isPendingTx
      ? notice
        ? `${tile.label}'s screen`
        : `Watch ${tile.label}'s screen`
      : isFocused
        ? "Minimize tile"
        : `Focus ${tile.label}`}
    aria-describedby={notice ? noticeId : undefined}
  >
    {#if isPoppedOut}
      <!-- The picture is in its own window; the slot says where it went
           rather than playing the same stream twice. -->
      <div class="flex flex-col items-center gap-1.5 text-muted-foreground">
        <SquareArrowOutUpRight class={compact ? "size-4" : "size-6"} />
        {#if !compact}
          <span class="text-xs font-mono">In its own window</span>
        {/if}
      </div>
    {:else if showVideo}
      <!-- Not while the tile has an encryption notice: a picture that no
           longer decrypts would sit frozen on its last good frame, so the
           tile falls back to the avatar and says why instead. -->
      <video
        autoplay
        playsinline
        muted
        class="h-full w-full {tile.kind === 'camera' ? 'object-cover' : 'object-contain'} {isFullscreen || isFocused
          ? 'bg-black'
          : ''} {tile.isLocal && tile.kind === 'camera' ? '-scale-x-100' : ''}"
        use:videoAction={tile.videoTrack!}
      ></video>
    {:else if !isPendingTx}
      {@const glow = displayPrefs.avatarTint ? glowFor(tile.avatarUrl) : null}
      {#if glow}
        <!-- The tile lit by the person in it. Both layers sit before the
             avatar in the DOM so the avatar paints over them. -->
        <div
          class="pointer-events-none absolute inset-0 transition-opacity duration-500"
          style={ambientStyle(glow)}
        ></div>
        <!-- Grain, and not only for the look: a wide radial gradient over a
             near-black tile bands into visible rings on an 8-bit display, and
             noise is what dithers it away. -->
        <div class="tile-grain pointer-events-none absolute inset-0"></div>
      {/if}
      <div
        class="relative flex items-center justify-center rounded-full {tile.isLocal
          ? 'bg-primary/20 text-primary'
          : 'bg-secondary text-secondary-foreground'} font-semibold overflow-hidden font-mono transition-[filter] duration-300
        {compact ? 'size-[2.66rem] text-sm' : 'size-[5.32rem] text-2xl'}"
        style="{tileColor ? `color: ${tileColor};` : ''}{rimStyle(
          glow,
          compact ? 0.5 : 1
        )}"
      >
        {#if tile.avatarUrl}
          <GifImage
            src={tile.avatarUrl}
            alt={tile.label}
            class="size-full object-cover"
            animate={speakers.speaking.has(tile.peerId)}
          />
        {:else}
          <span class="initial">{tile.label.charAt(0).toUpperCase()}</span>
        {/if}
      </div>
    {/if}

    {#if tile.kind === "screen" || tile.kind === "transmission" || isPendingTx}
      {@const audience = transmissionAudience(tile.peerId)}
      {#if audience.count > 0}
        <Tip text={audience.label}>
          {#snippet children(props)}
            <div
              {...props}
              class="absolute top-1.5 right-1.5 z-10 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-mono text-white"
            >
              <Eye class="size-3" />
              {audience.count}
            </div>
          {/snippet}
        </Tip>
      {/if}
    {/if}

    <!-- Pending transmission overlay - "Click to watch" -->
    {#if isPendingTx && !notice}
      <!-- pointer-events-none: the click target is the tile button itself,
           and this overlay was eating the audience badge's hover tooltip. -->
      <div
        class="pointer-events-none absolute inset-0 grid place-items-center bg-muted/30"
      >
        <div
          class="rounded-full border border-border bg-background/95 px-3 py-1.5 text-xs font-mono text-foreground shadow-sm transition-all group-hover:border-primary/50 group-hover:shadow-md"
        >
          Watch {tile.label}'s screen
        </div>
      </div>
    {/if}

    <!-- Stalled overlay: getStats saw the consumer stop advancing. A track
         object is proof a consumer exists, not that RTP still arrives
         (sfu-audit finding 14) - this is the honest signal instead. -->
    {#if tile.stalled && showVideo && !isPoppedOut}
      <div
        class="pointer-events-none absolute inset-0 grid place-items-center bg-background/50"
      >
        <div
          class="flex items-center gap-1.5 rounded-full border border-border bg-background/95 px-3 py-1.5 text-xs font-mono text-foreground shadow-sm"
        >
          {#if tile.kind === "screen"}
            <MonitorOff class="size-3.5" />
          {:else}
            <CameraOff class="size-3.5" />
          {/if}
          Frozen - reconnecting
        </div>
      </div>
    {/if}

    <!-- Encrypted video (call-media-e2ee.ts): the same pill as a frozen
         picture, with what to do on a tile that has room for it (the
         call-tile container query below). The tile is a button with its own
         label, so the full sentence reaches screen readers through
         aria-describedby, on every size of tile. -->
    {#if notice}
      {@const copy = TILE_MEDIA_NOTICE_COPY[notice]}
      {#if !isPoppedOut}
      <div
        class="pointer-events-none absolute inset-0 grid place-items-center bg-background/50 p-2"
      >
        <div
          class="flex max-w-full flex-col items-center gap-0.5 rounded-lg border border-border bg-background/95 px-3 py-1.5 text-center font-mono shadow-sm"
        >
          <span class="flex items-center gap-1.5 text-xs text-foreground">
            {#if tile.kind === "camera"}
              <CameraOff class="size-3.5 shrink-0" />
            {:else}
              <MonitorOff class="size-3.5 shrink-0" />
            {/if}
            {copy.title}
          </span>
          {#if copy.hint}
            <span class="tile-notice-hint text-[11px] text-muted-foreground">{copy.hint}</span>
          {/if}
        </div>
      </div>
      {/if}
      <span id={noticeId} class="sr-only">{copy.spoken}</span>
    {/if}

    {#if !tile.isLocal && tile.kind === "camera" && (tile.quality === "degraded" || tile.quality === "failed")}
      <!-- The pair-specific feedback that used to not exist: a link that is
           degraded (media stalled / ICE blip) or failed says so ON the
           peer it concerns, instead of only nudging the aggregate badge. -->
      <div
        class="pointer-events-none absolute right-1.5 top-1.5 z-20 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] {tile.quality ===
        'failed'
          ? 'text-red-400'
          : 'text-amber-400'}"
      >
        {tile.quality === "failed" ? "voice failed - redialing" : "voice degraded"}
      </div>
    {/if}

    <!-- Name badge -->
    {#if !isPendingTx}
      <!-- Capped to the tile, so a long name ends in an ellipsis rather
           than running off the edge. -->
      <div
        class="absolute bottom-1.5 left-1.5 flex h-5 min-w-0 max-w-[calc(100%-0.75rem)] items-center gap-1 rounded bg-black/60 px-1.5 pointer-events-none"
      >
        {#if tile.kind === "screen" || tile.kind === "transmission"}
          <MonitorIcon class="size-3 text-white" />
        {/if}
        {#if tile.kind === "camera" && tile.muted}
          <MicOff class="size-3 text-red-400" />
        {/if}
        {#if tile.kind === "camera" && tile.deafened}
          <HeadphoneOff class="size-3 text-red-400" />
        {/if}
        {#if tile.kind === "camera" && !tile.isLocal && tile.peerId}
          {@const withheldWhy = voiceWithheldReason(tile.peerId)}
          {#if withheldWhy}
            <!-- Your voice is not sent to them: the reverse of their mute.
                 "unknown": not named yet while you withhold from anyone. -->
            <EarOff
              class="size-3 text-amber-400"
              role="img"
              aria-label={withheldWhy === "chosen" ? "Not getting your voice" : "Not getting your voice until we know who this is"}
            />
          {/if}
        {/if}
        <span
          class="initial min-w-0 truncate text-xs text-white font-mono"
          style={tileColor ? `color: ${tileColor}` : ""}
        >
          {tile.kind === "transmission" || tile.kind === "screen"
            ? tile.isLocal ? "Your screen" : `${tile.label}'s screen`
            : tile.isLocal
              ? `${tile.label} (You)`
              : tile.label}
        </span>
        <!-- Relayed badge on call tiles: always shown, not gated on showConnectionInfo.
             That setting controls only the floating panel on the right. -->
        {#if !tile.isLocal && isRelayed(tile.peerId)}
          <!-- pointer-events-auto: the badge itself ignores the pointer so it
               does not swallow clicks on the tile, but the tooltip needs the
               hover. -->
          <Tip text={RELAY_TIP} side="top">
            {#snippet children(props)}
              <button
                {...props}
                type="button"
                aria-label="Relayed connection"
                class="pointer-events-auto ml-1 inline-flex cursor-help"
              >
                <Workflow class="size-3 text-blue-400" />
              </button>
            {/snippet}
          </Tip>
        {/if}
        <!-- This person's voice route, not the chat connection above: their
             audio goes through a TURN server (voiceRouteState). -->
        {#if !tile.isLocal && voiceRouteState.turn.has(tile.peerId)}
          <Tip text={TURN_TIP} side="top">
            {#snippet children(props)}
              <button
                {...props}
                type="button"
                aria-label="Voice via TURN"
                class="pointer-events-auto ml-1 inline-flex cursor-help"
              >
                <Radio class="size-3 text-yellow-400" />
              </button>
            {/snippet}
          </Tip>
        {/if}
      </div>
    {/if}
  </button>
  {#if displayPrefs.showScreenShareBanner && tile.isLocal && tile.kind === "screen" && isFocused}
    <div class="presenting-badge">
      <span class="size-2 shrink-0 rounded-full bg-red-400"></span><span>You're presenting</span>
      <button type="button" onclick={() => void stopScreenShare()}>Stop sharing</button>
    </div>
  {/if}
  </div>
{/if}
{/snippet}

{#if nobodyInCall}
  <!-- render nothing -->
{:else if othersInCallNotUs}
  <!-- Sized by its content, not by the viewport: a dvh height that fit a
       laptop put the join button on top of the avatars on a phone, with the
       microphone hint spilling over both. -->
  <div
    class="flex flex-col bg-background
      {beside ? 'min-h-0 flex-1' : 'shrink-0 border-b border-border'}"
  >
    <div class="flex-1 flex items-center justify-center py-3">
      <div class="flex flex-wrap items-center justify-center gap-1">
        {#each [...callPeerIds] as peerId (peerId)}
          {@const label = getPeerLabel(peerId)}
          {@const avatar = getPeerAvatar(peerId)}
          {@const state = callPeerStates.get(peerId)}
          {@const relayed = isRelayed(peerId)}
          <Tip text={label}>
            {#snippet children(props)}
          <div
            {...props}
            class="relative flex size-16 sm:size-20 items-center justify-center rounded-full bg-secondary text-2xl font-semibold text-secondary-foreground ring-2 ring-background font-mono transition-[filter] duration-300"
            style={rimStyle(displayPrefs.avatarTint ? glowFor(avatar) : null)}
          >
            {#if avatar}
              <!-- The image clips to the circle, not the container: with
                   overflow-hidden on the container the mute/deafen and relay
                   badges were shaved by the circle's edge. -->
              <GifImage
                src={avatar}
                alt={label}
                class="size-full rounded-full object-cover"
                animate={speakers.speaking.has(peerId)}
              />
            {:else}
              <span class="initial">{label.charAt(0).toUpperCase()}</span>
            {/if}
            <!-- Relayed badge on peer avatars in "others in call" view: always shown,
                 not gated on showConnectionInfo. That setting controls only the floating
                 panel on the right. -->
            {#if relayed}
              <Tip text={RELAY_TIP} side="top">
                {#snippet children(props)}
                  <button
                    {...props}
                    type="button"
                    aria-label="Relayed connection"
                    class="absolute -top-1 -right-1 cursor-help rounded-full bg-blue-500 p-0.5"
                  >
                    <Workflow class="size-3 text-white" />
                  </button>
                {/snippet}
              </Tip>
            {/if}

            <!-- On the rim, not over the face: a badge cut out of the circle
                 by a ring in the page's colour, like the relay badge above. -->
            {#if state?.muted || state?.deafened}
              <div
                class="absolute -right-1 -bottom-1 flex h-6 min-w-6 items-center justify-center gap-0.5 rounded-full bg-zinc-800 px-1 text-red-400 ring-2 ring-background"
              >
                {#if state?.muted}
                  <MicOff class="size-3.5" />
                {/if}
                {#if state?.deafened}
                  <HeadphoneOff class="size-3.5" />
                {/if}
              </div>
            {/if}
          </div>
            {/snippet}
          </Tip>
        {/each}
      </div>
    </div>
    <div class="flex flex-col items-center pb-4">
      <button
        type="button"
        onclick={joinThisCall}
        disabled={transportState.connecting || transportState.joiningCall}
        aria-busy={transportState.joiningCall}
        class:animate-pulse={transportState.joiningCall}
        class="group relative flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/30 transition-all duration-200 hover:bg-primary/90 hover:scale-105 hover:shadow-primary/50 disabled:opacity-60 disabled:hover:scale-100"
      >
        <!-- A first DeepFilterNet3 use downloads ~12 MB before the mic starts. -->
        {#if transportState.joiningCall && voiceProcessing.loading}
          <Loader2 class="size-4 animate-spin" />
        {:else}
          <Phone class="size-4" />
        {/if}
        {transportState.joiningCall
          ? voiceProcessing.loading
            ? "Loading noise suppression…"
            : "Joining..."
          : transportState.connecting
            ? "Connecting..."
            : inOtherCall
              ? "Switch to this call"
              : "Join call"}
      </button>
      <!-- No note under "Switch to this call": the button says it. mt-3:
           the button's glow reaches past its edge, and a note any nearer
           reads as part of it. -->
      {#if micPermission !== "granted"}
        <p class="mt-3 px-4 text-center text-[11px] text-muted-foreground">
          Joining turns on your microphone. Your browser will ask first.
        </p>
      {/if}
    </div>
  </div>
{:else if inThisCall}
  <!-- The left/right insets matter in landscape, which is how a phone is held
       for a video call: the notch and the rounded corners eat the edges of the
       stage otherwise. -->
  <div
    bind:this={panelEl}
    role="group"
    aria-label="Call"
    oncontextmenu={openViewMenu}
    style={panelSizeStyle}
    class="flex flex-col relative bg-background pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] {panelSizeClass}"
    class:cursor-hidden={isFullscreen && !controlsVisible}
  >

    <!-- Always-mounted remote audio elements -->
    {#each remoteAudio as a (a.id)}
      <!-- svelte-ignore a11y_media_has_caption -->
      <audio data-remote style="display:none" autoplay use:audioAction={a.track}
      ></audio>
    {/each}

    <!-- Tile area -->
    {#if isSmallScreen}
      <div class="call-mobile-header">
        {@render callDetails()}
        {@render layoutButton()}
      </div>
    {/if}
    <div class="relative flex-1 min-h-0 overflow-hidden bg-zinc-950 p-2">
      <div class="relative h-full w-full" bind:clientWidth={tileAreaWidth} bind:clientHeight={tileAreaHeight}>
        {#each layoutGroups.main as tile, index (tile.id)}
          {@const rect = mainRects[index]}
          <div class="call-layout-cell absolute" style={`left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;height:${rect.h}px`}>
            {@render callTile(tile, !layoutGroups.grid, tile.kind === "camera" && speakers.speaking.has(tile.peerId), visibleTiles.length === 1, false, () => pinTile(tile.id), () => {
              if (callFocus.pinnedTileId === tile.id) callFocus.pinnedTileId = null;
              else pinTile(tile.id);
            })}
          </div>
        {/each}
        {#if !visibleTiles.length}
          <div class="flex h-full items-center justify-center text-xs text-zinc-400 font-mono">No tiles to show. Change your Layout filters.</div>
        {/if}
        {#if !layoutGroups.grid && shownThumbnails.length + stripGeometry.more > 0}
          <!-- 8px bigger than its tiles on every side (the stage's own
               padding), padded back in: the strip clips, and a speaker's
               ring and its 8px glow are drawn outside the tile. An inset
               ring instead sat under the video and barely showed. -->
          <div
            class="camera-strip absolute flex gap-2 {stripGeometry.side ? 'flex-col' : 'flex-row'} {stripGeometry.scroll ? 'overflow-x-auto' : 'justify-center overflow-hidden'}"
            style={stripGeometry.side
              ? `right:-8px;top:-8px;bottom:-8px;width:${stripGeometry.tileW + 16}px;padding:8px`
              : `left:-8px;right:-8px;${stripGeometry.top ? "top" : "bottom"}:-8px;height:${stripGeometry.tileH + 16}px;padding:8px`}
          >
            {#each shownThumbnails as tile (tile.id)}
              <div class="call-layout-cell shrink-0" style={`width:${stripGeometry.tileW}px;height:${stripGeometry.tileH}px`}>
                {@render callTile(tile, false, tile.kind === "camera" && speakers.speaking.has(tile.peerId), false, true, () => pinTile(tile.id), () => (callFocus.pinnedTileId = null))}
              </div>
            {/each}
            {#if stripGeometry.more > 0}
              <div class="flex shrink-0 flex-col items-center justify-center gap-1 rounded-[10px] bg-zinc-800 font-mono" style={`width:${stripGeometry.tileW}px;height:${stripGeometry.tileH}px`} aria-label={`${stripGeometry.more} more people`}>
                <strong class="text-xl">+{stripGeometry.more}</strong><span class="text-[11px] text-zinc-300">more people</span>
              </div>
            {/if}
          </div>
          <div class="absolute z-30" style={stripGeometry.side
            ? `left:${stripGeometry.mainW + 4}px;top:0;bottom:0;width:0`
            : `top:${stripGeometry.top ? stripGeometry.tileH + 4 : stripGeometry.mainH + 4}px;left:0;right:0;height:0`}>
            <SplitHandle
              orientation={stripGeometry.side ? "column" : "row"}
              label="Resize camera strip"
              valueNow={100 * (stripGeometry.side ? stripGeometry.tileW / Math.max(1, tileAreaWidth) : stripGeometry.tileH / Math.max(1, tileAreaHeight))}
              class={stripGeometry.side ? "-translate-x-1/2" : "-translate-y-1/2"}
              onstart={() => { stripDragFrom = stripGeometry.side ? stripGeometry.tileW : stripGeometry.tileH; stripDragPx = stripDragFrom; }}
              onmove={(delta) => (stripDragPx = resizeStrip(stripGeometry.top ? stripDragFrom + delta : stripDragFrom - delta))}
              onend={() => { if (stripDragPx !== null) setCallLayoutPrefs({ stripPx: stripDragPx }); stripDragPx = null; }}
              onreset={() => setCallLayoutPrefs({ stripPx: null })}
              onstep={(direction) => setCallLayoutPrefs({ stripPx: resizeStrip((stripGeometry.side ? stripGeometry.tileW : stripGeometry.tileH) + (stripGeometry.top ? 1 : -1) * direction * 16) })}
            />
          </div>
        {/if}
      </div>
    </div>

    <!-- Persistent plugin content layer: mounted once per joined tile,
         positioned over the placeholder wherever the layout puts it, so a
         focus change never remounts (and thus never reloads) an iframe.
         pointer-events-none lets clicks fall through to the placeholder;
         plugin controls re-enable their own. -->
    {#each joinedPluginTileData as pt (pt.id)}
      {@const rect = pluginRects[pt.id]}
      <!-- The layer ignores the pointer, so a right-click over the plugin's
           CONTENT already reaches the placeholder below. This handler is for
           the plugin's own controls, which re-enable pointer events: without
           it, a right-click on those bubbled to the panel and opened the
           grid menu. Content inside a cross-origin iframe never reaches
           either - the browser keeps its own menu there, by design. -->
      <div
        role="none"
        oncontextmenu={(e) => openTileMenu(e, pt)}
        class="pointer-events-none absolute z-10 overflow-hidden rounded-lg"
        style={rect
          ? `left:${rect.x}px; top:${rect.y}px; width:${rect.w}px; height:${rect.h}px;`
          : "left:0; top:0; width:1px; height:1px; opacity:0;"}
      >
        <PluginCallTileView
          pluginId={pt.pluginId!}
          cardId={pt.cardId!}
          roomCode={pt.pluginRoomCode!}
          chromeVisible={dockedControls ? panelMouse !== null : controlsVisible}
          focused={callFocus.pinnedTileId === pt.id}
          setFocused={(on) => (callFocus.pinnedTileId = on ? pt.id : null)}
        />
      </div>
    {/each}

    <!-- Call controls. Docked = a REAL flex row below the tiles, not an
         absolute bar floating over a padding band sized by guesswork: the
         band (pb-14) was shorter than the bar, so the controls always bled
         over the bottom tile row, and once the watching cluster (stop
         button + volume) widened the bar it sat squarely on top of the
         tiles - "undocked" in all but state. In flow, the tile area shrinks
         around whatever height the bar actually has. The immersive modes
         keep the floating overlay. -->
    <div
      role="group"
      aria-label="Call controls"
      class={cn(
        "transition-all duration-300 z-20",
        // pb / bottom carry the home-indicator inset in both branches: this
        // is the lowest thing on the screen in a call, and on a phone it sat
        // under the gesture bar.
        dockedControls
          ? cn(
              "relative shrink-0 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]",
              // Small screens' inner layout is a full-width 3-column grid;
              // desktop is a shrink-to-fit cluster row that wants centering.
              isSmallScreen ? "w-full px-2" : "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center px-4 min-h-[72px]"
            )
          : cn(
              isSmallScreen
                ? "absolute left-2 right-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))]"
                : "absolute inset-x-0 bottom-0 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center px-4 min-h-[72px] bg-zinc-950/90",
              !controlsVisible &&
                "opacity-0 pointer-events-none translate-y-4"
            )
      )}
      onmouseenter={() => {
        if (isSmallScreen) return;
        hoveringControls = true;
        showControls();
      }}
      onmouseleave={() => {
        if (isSmallScreen) return;
        hoveringControls = false;
        if (!dockedControls) startHideTimer();
      }}
    >
      {#if videoBlocked}
        <span id={videoBlockedId} class="sr-only">{VIDEO_UNAVAILABLE_REASON}</span>
      {/if}
      {#if !isSmallScreen}
        <div class="text-xs text-zinc-400 font-mono">{@render callDetails()}</div>
        <div class="order-last justify-self-end pl-4">{@render layoutButton()}</div>
      {/if}
      {#if isSmallScreen}
        <!-- 1fr auto 1fr, not three equal thirds: the mic/camera/screen card
             is wider than a third of a phone, and an equal column let it
             run under the hang-up button. An fr track never goes below its
             content, so the card takes what it needs and hang-up stays
             centred whenever there is room to. -->
        <div class="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          <div class="flex justify-start">
            <div
              class={cn(
                "flex gap-1.5",
                !dockedControls && "rounded-xl border border-white/10 bg-zinc-900/95 p-2"
              )}
            >
              <Tip text={micTip}>
                {#snippet children(props)}
              <button
                {...props}
                type="button"
                onclick={onMicButton}
                aria-label={micLabel}
                aria-pressed={micProblem ? undefined : muted}
                class="group relative flex h-10 w-10 items-center justify-center rounded-lg transition-all duration-200 shrink-0
                {micProblem
                  ? 'bg-amber-500/15 text-amber-500 hover:bg-amber-500/25 ring-1 ring-amber-500/50'
                  : muted
                  ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30 ring-1 ring-red-500/50'
                  : 'bg-white/10 text-zinc-100 hover:bg-white/20'}"
              >
                {#if muted || micProblem}
                  <MicOff class="size-3.5" />
                {:else}
                  <Mic class="size-3.5" />
                {/if}
              </button>
                {/snippet}
              </Tip>
              <!-- Deafen only rides here when the controls are UNDOCKED
                   (fullscreen, or the focused immersive view): docked, the
                   sidebar's own Deafen is right there, and a second copy
                   would only add noise. Undocked, that sidebar is out of
                   reach and this bar is the only control surface. -->
              {#if !dockedControls}
              <Tip text={deafened ? "Undeafen" : "Deafen"}>
                {#snippet children(props)}
              <button
                {...props}
                type="button"
                onclick={toggleDeafen}
                aria-label={deafened ? "Undeafen" : "Deafen"}
                aria-pressed={deafened}
                class="group relative flex h-10 w-10 items-center justify-center rounded-lg transition-all duration-200 shrink-0
                {deafened
                  ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30 ring-1 ring-red-500/50'
                  : 'bg-white/10 text-zinc-100 hover:bg-white/20'}"
              >
                {#if deafened}
                  <HeadphoneOff class="size-3.5" />
                {:else}
                  <Headphones class="size-3.5" />
                {/if}
              </button>
                {/snippet}
              </Tip>
              {/if}
              <Tip text={cameraBlocked ? VIDEO_UNAVAILABLE_REASON : cameraOff ? "Turn on camera" : "Turn off camera"}>
                {#snippet children(props)}
              <button
                {...props}
                type="button"
                onclick={cameraBlocked ? undefined : cameraOnPressed}
                oncontextmenu={onCameraButtonMenu}
                aria-disabled={cameraBlocked || undefined}
                {...(cameraBlocked ? { "aria-describedby": videoBlockedId } : {})}
                disabled={transportState.cameraPending}
                aria-busy={transportState.cameraPending}
                class:animate-pulse={transportState.cameraPending}
                aria-label={cameraOff ? "Turn on camera" : "Turn off camera"}
                aria-pressed={!cameraOff}
                class="group relative flex h-10 w-10 items-center justify-center rounded-lg transition-all duration-200 shrink-0
                  {cameraBlocked
                  ? 'bg-white/10 text-zinc-100 opacity-50 cursor-not-allowed'
                  : !cameraOff
                  ? 'bg-primary/20 text-primary hover:bg-primary/30 ring-1 ring-primary/50'
                  : 'bg-white/10 text-zinc-100 hover:bg-white/20'}"
              >
                <!-- The icon is the state; the label is what a press does.
                     Red is kept for muted, deafened and leaving. -->
                <Camera class="size-3.5" />
              </button>
                {/snippet}
              </Tip>
              {#if canScreenShare}
                <Tip text={shareBlocked ? VIDEO_UNAVAILABLE_REASON : screenSharing ? "Stop screen share" : "Share screen"}>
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
                  aria-label={screenSharing
                    ? "Stop screen share"
                    : "Share screen"}
                  aria-pressed={screenSharing}
                  class="flex group relative h-10 w-10 items-center justify-center rounded-lg transition-all duration-200 shrink-0
                    {shareBlocked
                    ? 'bg-white/10 text-zinc-100 opacity-50 cursor-not-allowed'
                    : screenSharing
                    ? 'bg-primary/20 text-primary hover:bg-primary/30 ring-1 ring-primary/50'
                    : 'bg-white/10 text-zinc-100 hover:bg-white/20'}"
                >
                  <Monitor class="size-3.5" />
                </button>
                  {/snippet}
                </Tip>
              {/if}
            </div>
          </div>

          <div class="flex justify-center">
            <Tip text="Leave call">
              {#snippet children(props)}
            <button
              {...props}
              type="button"
              onclick={onHangUp}
              aria-label="Leave call"
              class="group relative flex h-10 w-[3.6rem] items-center justify-center rounded-lg bg-linear-to-br from-red-500 to-red-600 text-white shadow-lg shadow-red-500/30 transition-all duration-200 hover:from-red-400 hover:to-red-500"
            >
              <PhoneOff class="size-3.5" />
            </button>
              {/snippet}
            </Tip>
          </div>

          <!-- Wraps, upwards, where a narrow phone has no room for it all. -->
          <div class="flex flex-wrap-reverse items-center justify-end gap-1.5">
            {#if isWatchingTransmission}
              <div
                data-transmission-volume
                class="relative flex items-center gap-2 rounded-xl border border-white/10 bg-zinc-900/95 px-2 py-2"
              >
                <Tip text={stopWatchingLabel}>
                  {#snippet children(props)}
                <button
                  {...props}
                  type="button"
                  onclick={stopCurrentWatch}
                  aria-label={stopWatchingLabel}
                  class="flex h-8 w-8 items-center justify-center rounded-lg bg-red-500/20 text-red-400 transition-all duration-200 hover:bg-red-500/30 ring-1 ring-red-500/50"
                >
                  <Radio class="size-4" />
                </button>
                  {/snippet}
                </Tip>
                <button
                  type="button"
                  onclick={() => {
                    showTransmissionVolume = !showTransmissionVolume;
                  }}
                  aria-label="Screen share volume"
                  aria-expanded={showTransmissionVolume}
                  class="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 transition-colors"
                >
                  {#if transmissionOutputVolume === 0}
                    <VolumeX class="size-4 shrink-0" />
                  {:else if transmissionOutputVolume < 1}
                    <Volume1 class="size-4 shrink-0" />
                  {:else}
                    <Volume2 class="size-4 shrink-0" />
                  {/if}
                </button>

                {#if showTransmissionVolume}
                  <div
                    class="absolute right-0 bottom-[calc(100%+0.45rem)] w-32 rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-2 shadow-lg"
                  >
                    <div
                      onpointerdowncapture={rememberTransmissionVolume}
                      onkeydowncapture={rememberTransmissionVolume}
                    >
                      <Slider
                        type="single"
                        min={0}
                        max={1}
                        step={0.05}
                        value={transmissionOutputVolume}
                        onValueChange={handleTransmissionVolumeChange}
                        class="w-full"
                      />
                    </div>
                  </div>
                {/if}
              </div>
            {/if}
            <div class="flex flex-wrap-reverse justify-end gap-1.5">
              {@render stageButtons(
                "flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/10 bg-zinc-900/95 transition-colors hover:bg-zinc-800",
                "size-3.5"
              )}
            </div>
          </div>
        </div>
      {:else}
        <div class="flex max-w-full flex-wrap items-center justify-center gap-4">
          <div
            class={cn(
              "flex gap-2",
              !dockedControls &&
                "bg-zinc-900/95 border border-white/10 rounded-xl p-3 py-2"
            )}
          >
            <Tip text={micTip}>
              {#snippet children(props)}
            <button
              {...props}
              type="button"
              onclick={onMicButton}
              aria-label={micLabel}
              aria-pressed={micProblem ? undefined : muted}
              class="group relative flex {ctrlSize} items-center justify-center rounded-lg transition-all duration-200 shrink-0
              {micProblem
                ? 'bg-amber-500/15 text-amber-500 hover:bg-amber-500/25 ring-1 ring-amber-500/50'
                : muted
                ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30 ring-1 ring-red-500/50'
                : 'bg-white/10 text-zinc-100 hover:bg-white/20 hover:scale-105'}"
            >
              {#if muted || micProblem}
                <MicOff class="size-4" />
              {:else}
                <Mic class="size-4" />
              {/if}
            </button>
              {/snippet}
            </Tip>
              <!-- Deafen only rides here when the controls are UNDOCKED
                   (fullscreen, or the focused immersive view): docked, the
                   sidebar's own Deafen is right there, and a second copy
                   would only add noise. Undocked, that sidebar is out of
                   reach and this bar is the only control surface. -->
              {#if !dockedControls}
              <Tip text={deafened ? "Undeafen" : "Deafen"}>
                {#snippet children(props)}
              <button
                {...props}
                type="button"
                onclick={toggleDeafen}
                aria-label={deafened ? "Undeafen" : "Deafen"}
                aria-pressed={deafened}
                class="group relative flex {ctrlSize} items-center justify-center rounded-lg transition-all duration-200 shrink-0
                {deafened
                  ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30 ring-1 ring-red-500/50'
                  : 'bg-white/10 text-zinc-100 hover:bg-white/20'}"
              >
                {#if deafened}
                  <HeadphoneOff class="size-4" />
                {:else}
                  <Headphones class="size-4" />
                {/if}
              </button>
                {/snippet}
              </Tip>
              {/if}
            <Tip text={cameraBlocked ? VIDEO_UNAVAILABLE_REASON : cameraOff ? "Turn on camera" : "Turn off camera"}>
              {#snippet children(props)}
            <button
              {...props}
              type="button"
              onclick={cameraBlocked ? undefined : cameraOnPressed}
              oncontextmenu={onCameraButtonMenu}
              aria-disabled={cameraBlocked || undefined}
              {...(cameraBlocked ? { "aria-describedby": videoBlockedId } : {})}
              disabled={transportState.cameraPending}
              aria-busy={transportState.cameraPending}
              class:animate-pulse={transportState.cameraPending}
              aria-label={cameraOff ? "Turn on camera" : "Turn off camera"}
              aria-pressed={!cameraOff}
              class="group relative flex {ctrlSize} items-center justify-center rounded-lg transition-all duration-200 shrink-0
                {cameraBlocked
                ? 'bg-white/10 text-zinc-100 opacity-50 cursor-not-allowed'
                : !cameraOff
                ? 'bg-primary/20 text-primary hover:bg-primary/30 ring-1 ring-primary/50'
                : 'bg-white/10 text-zinc-100 hover:bg-white/20 hover:scale-105'}"
            >
              <!-- The icon is the state; the label is what a press does. -->
              <Camera class="size-4" />
            </button>
              {/snippet}
            </Tip>

            {#if canScreenShare}
              <Tip text={shareBlocked ? VIDEO_UNAVAILABLE_REASON : screenSharing ? "Stop screen share" : "Share screen"}>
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
                aria-label={screenSharing
                  ? "Stop screen share"
                  : "Share screen"}
                aria-pressed={screenSharing}
                class="flex group relative {ctrlSize} items-center justify-center rounded-lg transition-all duration-200 shrink-0
                  {shareBlocked
                  ? 'bg-white/10 text-zinc-100 opacity-50 cursor-not-allowed'
                  : screenSharing
                  ? 'bg-primary/20 text-primary hover:bg-primary/30 ring-1 ring-primary/50'
                  : 'bg-white/10 text-zinc-100 hover:bg-white/20 hover:scale-105'}"
              >
                <Monitor class="size-4" />
              </button>
                {/snippet}
              </Tip>
            {/if}
          </div>

          {#if showDeviceSettings}
          <Tip text="Camera and audio">
            {#snippet children(props)}
          <button
            {...props}
            type="button"
            onclick={() => (deviceSettingsOpen = true)}
            aria-label="Camera and audio settings"
            class={cn(
              "group relative flex items-center justify-center rounded-lg bg-white/10 text-zinc-100 transition-all duration-200 hover:bg-white/20 hover:scale-105 shrink-0",
              coarsePointer ? "h-11 w-11" : "h-8 w-8 md:h-10 md:w-10"
            )}
          >
            <SlidersHorizontal class="md:size-5 size-4" />
          </button>
            {/snippet}
          </Tip>
          {/if}

          <Tip text="Leave call">
            {#snippet children(props)}
          <button
            {...props}
            type="button"
            onclick={onHangUp}
            aria-label="Leave call"
            class={cn(
              "group relative flex items-center justify-center rounded-lg bg-linear-to-br from-red-500 to-red-600 text-white shadow-lg shadow-red-500/30 transition-all duration-200 hover:from-red-400 hover:to-red-500 hover:scale-105 hover:shadow-red-500/50 shrink-0",
              coarsePointer ? "h-11 w-16" : "h-8 w-16 md:h-10 md:w-16"
            )}
          >
            <PhoneOff class="md:size-5 size-4" />
          </button>
            {/snippet}
          </Tip>

          {#if isWatchingTransmission}
            <!-- Docked, the stop button stands bare like the mic/cam/screen
                 buttons beside it and only the volume group keeps a card;
                 floating, the whole cluster shares one card like the rest. -->
            <div
              class={cn(
                "relative flex items-center gap-2",
                !dockedControls &&
                  "rounded-xl bg-zinc-900/95 border border-white/10 p-3 py-2"
              )}
            >
              <Tip text={stopWatchingLabel}>
                {#snippet children(props)}
              <button
                {...props}
                type="button"
                onclick={stopCurrentWatch}
                aria-label={stopWatchingLabel}
                class="flex h-8 w-8 md:h-10 md:w-10 items-center justify-center rounded-lg bg-red-500/20 text-red-400 transition-all duration-200 hover:bg-red-500/30 ring-1 ring-red-500/50"
              >
                <Radio class="size-4" />
              </button>
                {/snippet}
              </Tip>
              <div
                class={cn(
                  "flex items-center gap-2 px-1",
                  // As tall as the buttons beside it.
                  dockedControls &&
                    "h-11 rounded-xl bg-zinc-900/95 border border-white/10 px-3"
                )}
              >
                <button
                  type="button"
                  onclick={() =>
                    transmissionOutputVolume === 0
                      ? unmuteTransmission()
                      : muteTransmission()}
                  aria-label={transmissionOutputVolume === 0
                    ? "Unmute screen share"
                    : "Mute screen share"}
                  class="flex items-center justify-center text-zinc-400 hover:text-zinc-100 transition-colors"
                >
                  {#if transmissionOutputVolume === 0}
                    <VolumeX class="size-4 shrink-0" />
                  {:else if transmissionOutputVolume < 1}
                    <Volume1 class="size-4 shrink-0" />
                  {:else}
                    <Volume2 class="size-4 shrink-0" />
                  {/if}
                </button>
                <div
                  class="w-24"
                  onpointerdowncapture={rememberTransmissionVolume}
                  onkeydowncapture={rememberTransmissionVolume}
                >
                  <Slider
                    type="single"
                    min={0}
                    max={1}
                    step={0.05}
                    value={transmissionOutputVolume}
                    onValueChange={handleTransmissionVolumeChange}
                    class="w-24"
                  />
                </div>
              </div>
            </div>
          {/if}
        </div>
      {/if}
    </div>

    {#if !isSmallScreen}
    <!-- Same visibility rule as plugin tile chrome: these corner buttons sit
         OVER the video, so they only exist while the mouse is on the call
         section (windowed) or the fullscreen chrome is up. Per-tile copies
         used to sit on the tiles themselves (two PiP buttons for one window);
         a tile's own are in its right-click menu. -->
    <div
      class={cn(
        "absolute top-3 right-3 sm:top-4 sm:right-4 z-20 flex items-center gap-2 transition-all duration-300",
        !(dockedControls ? panelMouse !== null : controlsVisible) &&
          "opacity-0 pointer-events-none"
      )}
    >
      {@render stageButtons(headerBtn, "size-4")}
    </div>
    {/if}

    <!-- The line under the stage, straddling the panel's bottom edge. -->
    {#if showStageHandle}
      <SplitHandle
        orientation="row"
        label="Resize the call"
        valueNow={(stagePx / viewportPx) * 100}
        snapped={stageSnap !== null}
        class="bottom-0 translate-y-1/2"
        onstart={stageDragStart}
        onmove={stageDragMove}
        onend={stageDragEnd}
        onreset={() => setCallStageHeight(null)}
        onstep={stageStep}
      />
    {/if}

    <!-- Both menus live inside the panel on purpose. The panel is the element
         handed to requestFullscreen, and only the fullscreen element's own
         subtree is painted - a menu rendered as its sibling exists in the DOM
         but is invisible for as long as the call is fullscreen, however high
         its z-index. -->
    {#if viewMenu}
      <div
        role="dialog"
        aria-label="Layout"
        tabindex="-1"
        use:mountLayoutMenu
        class="fixed z-50 w-[340px] max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] overflow-y-auto"
        style="top: {viewMenu.y}px; left: {viewMenu.x}px"
        onkeydown={() => {}}
        onclick={(e) => e.stopPropagation()}
        oncontextmenu={(e) => e.preventDefault()}
      >
        <CallLayoutMenu phone={isSmallScreen} />
      </div>
    {/if}

    {#if tileMenu && tileMenuTile}
      {@const menuTile = tileMenuTile}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        role="menu"
        tabindex="-1"
        class="fixed z-50 w-56 rounded-md border border-border bg-popover py-1 shadow-xl font-mono"
        style="top: {tileMenuPos.y}px; left: {tileMenuPos.x}px"
        onkeydown={() => {}}
        onclick={(e) => e.stopPropagation()}
        oncontextmenu={(e) => e.preventDefault()}
      >
        {#each tileMenuRows as row, index (index)}
          {#if row.type === "label"}
            <p class="truncate px-3 pb-1 pt-0.5 text-xs text-muted-foreground">
              {row.text}
            </p>
          {:else if row.type === "separator"}
            <div class="my-1 border-t border-border"></div>
          {:else if row.type === "volume"}
            {@const isPeer = row.target === "peer"}
            {@const percent = isPeer
              ? peerVolumeSlider
              : Math.round(transmissionOutputVolume * 100)}
            <!-- A raw range input, deliberately: it is the one control in a
                 menu that a pointer drags rather than clicks, and the e2e
                 peer-volume scenario asserts on exactly this element. -->
            <div class="mt-1 border-t border-border px-3 pb-2 pt-2">
              <div class="flex items-center justify-between pb-1.5">
                <span class="text-xs text-muted-foreground">
                  {isPeer ? "Volume" : "Share volume"}
                </span>
                <span
                  class="text-xs tabular-nums {percent <= 0
                    ? 'text-destructive'
                    : 'text-primary'}"
                  >{isPeer ? peerVolumePercent : `${percent}%`}</span
                >
              </div>
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                value={percent}
                aria-label={isPeer
                  ? `Volume for ${menuTile.label}`
                  : `Volume for ${menuTile.label}'s screen`}
                onpointerdown={() => (isPeer ? rememberPeerVolume() : rememberTransmissionVolume())}
                onkeydown={() => (isPeer ? rememberPeerVolume() : rememberTransmissionVolume())}
                oninput={(e) =>
                  isPeer
                    ? onPeerVolume(Number(e.currentTarget.value))
                    : handleTransmissionVolumeChange(
                        Number(e.currentTarget.value) / 100
                      )}
                class="h-1 w-full cursor-pointer appearance-none rounded-full accent-primary"
                style={`background: linear-gradient(to right, var(--primary) ${percent}%, var(--muted) ${percent}%) center / 100% 4px no-repeat`}
              />
              <p class="pt-1 text-[10px] text-muted-foreground">
                Only changes what you hear
              </p>
            </div>
          {:else}
            {@const Icon = TILE_MENU_ICONS[row.icon]}
            <button
              type="button"
              role={row.checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-checked={row.checked}
              disabled={row.disabled}
              class="flex w-full items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 {row.disabled
                ? ''
                : 'cursor-pointer'} {row.danger ? 'text-destructive' : ''}"
              onclick={() => void runTileAction(menuTile, row.action)}
            >
              {#if row.pluginIcon}
                <PluginIcon icon={row.pluginIcon} class="size-4 shrink-0" />
              {:else}
                <Icon class="size-4 shrink-0" />
              {/if}
              <span class="flex-1 truncate text-left">{row.label}</span>
              {#if row.checked}
                <Check class="size-3.5 shrink-0 text-primary" />
              {/if}
            </button>
          {/if}
        {/each}
      </div>
    {/if}

    {#if picturePanel && localVideoTrack}
      <CallCameraPicture
        track={localVideoTrack}
        x={picturePanel.x}
        y={picturePanel.y}
        above={picturePanel.above}
        onClose={() => (picturePanel = null)}
      />
    {/if}
  </div>
{/if}

{#if profileCardFor}
  <UserProfileCard
    open={!!profileCardFor}
    onOpenChange={(open) => {
      if (!open) profileCardFor = null;
    }}
    did={profileCardFor.did}
    name={profileCardFor.name}
    avatarUrl={profileCardFor.avatarUrl}
    color={profileCardFor.color}
    roomCode={profileRoom}
    onMessage={() => {
      const pid = profileCardFor!.peerId;
      profileCardFor = null;
      void openDmPanel(pid);
    }}
    onTogglePhonebook={() => void togglePhonebook(profileCardFor!.peerId)}
    inPhonebook={isInPhonebook(profileCardFor.peerId)}
  />
{/if}

{#if connectionDetails}
  <PeerConnectionDetails
    peerId={connectionDetails.peerId}
    name={connectionDetails.name}
    onClose={() => (connectionDetails = null)}
  />
{/if}

<Dialog bind:open={deviceSettingsOpen}>
  <DialogContent
    class="bg-card border-border text-card-foreground font-mono w-full sm:max-w-lg flex flex-col p-0 max-h-[85dvh]"
    closeClass="top-5"
  >
    <DialogHeader class="px-6 py-4 border-b border-border shrink-0">
      <DialogTitle class="font-mono text-base font-semibold">
        Camera and audio
      </DialogTitle>
    </DialogHeader>
    <!-- pb only: DialogContent is a grid with gap-4, so a top padding here
         doubles the space under the header. Same as SettingsDialog. -->
    <div class="flex-1 overflow-y-auto px-4 pb-4">
      <AudioSettings />
    </div>
  </DialogContent>
</Dialog>

<svelte:window
  onclick={closeMenus}
  onkeydown={(e) => {
    if (e.key === "Escape") {
      if (picturePanel && !tileMenu && !viewMenu) {
        picturePanel = null;
        return;
      }
      const anchor = viewMenu ? layoutMenuAnchor : null;
      closeMenus();
      anchor?.focus();
    }
  }}
/>

<style>
  .call-layout-cell { min-width:0; min-height:0; }
  .call-layout-cell > :global(*) { width:100%; height:100%; min-width:0; min-height:0; aspect-ratio:auto; border-radius:10px; }
  .call-layout-cell > :global(div > button.group) { border-radius:10px; background-color:#18181b; }
  .camera-strip { scrollbar-width:thin; }
  /* A tile measures itself, so its notice can tell whether there is room for
     the hint line. Every tile's size is set from outside (its layout cell),
     never by its content, so size containment changes nothing else. The
     hint is about 46px of pill on one line and 62px on two; centred, it
     must clear the name badge (about 26px from the bottom edge), which
     takes 140px of height. Under 280px of width the hint runs to three
     lines, so those tiles keep the title alone. */
  .call-tile { container: call-tile / size; }
  .tile-notice-hint { display:none; }
  @container call-tile (min-width: 280px) and (min-height: 140px) {
    .tile-notice-hint { display:block; }
  }
  .call-layout-button { display:flex; align-items:center; gap:8px; height:44px; padding:0 14px; border-radius:10px; background:rgb(255 255 255 / 10%); color:#fafafa; font:12px ui-monospace,monospace; cursor:pointer; white-space:nowrap; }
  .call-layout-button:hover, .call-layout-button[aria-expanded="true"] { background:rgb(255 255 255 / 20%); }
  .call-layout-button:focus-visible { outline:2px solid #24f29a; outline-offset:2px; }
  .call-mobile-header { display:flex; align-items:center; justify-content:space-between; min-height:44px; padding:0 8px; border-bottom:1px solid #27272a; font:12px ui-monospace,monospace; color:#a1a1aa; }
  .call-mobile-header .call-layout-button { background:transparent; }
  .presenting-badge { position:absolute; top:12px; left:50%; transform:translateX(-50%); display:flex; align-items:center; gap:10px; padding:5px 5px 5px 14px; border:1px solid #3f3f46; border-radius:999px; background:#09090be0; color:#fafafa; white-space:nowrap; font:12px ui-monospace,monospace; }
  .presenting-badge button { border-radius:999px; padding:6px 12px; background:#dc2626; color:#fafafa; cursor:pointer; }
  /* Static film grain: one tiled SVG turbulence, desaturated so it is grain
     and not confetti, overlaid so it darkens and lightens rather than washing
     the tile grey. No animation - a call already has enough moving. */
  .tile-grain {
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
    opacity: 0.16;
    mix-blend-mode: overlay;
  }

  /* Connecting tiles: a pronounced opacity wave - Tailwind's pulse was too
     subtle to read as "not here yet". */
  .connecting-wave {
    animation: connecting-wave 1.4s ease-in-out infinite;
  }
  @keyframes connecting-wave {
    0%,
    100% {
      opacity: 0.9;
    }
    50% {
      opacity: 0.2;
    }
  }
</style>
