<script lang="ts">
  import {
    transportState,
    peerIdToDid,
    didToPeerId,
    selfId,
    peerId as selfPeerId,
    isRelayed,
    getRoomUsers,
  } from "$lib/transport/transport.svelte";
  import { looksLikePeerId } from "$lib/identity/identity-utils";
  import {
    derivePeerOnlineState,
    nextGraceExpiry,
    PEER_PROOF_GRACE_MS,
  } from "$lib/peer-online-status";
  import { keepUnchanged } from "$lib/stable-rows";
  import {
    openDmPanel,
    addToPhonebook,
    isInPhonebook,
    removeFromPhonebook,
    blockPerson,
    unblockPerson,
  } from "$lib/transport/dm.svelte";
  import { isBlockedDid } from "$lib/blocks.svelte";
  import { profileStore, getScopedProfile, loadProfile } from "$lib/profile.svelte";
  import { displayPrefs } from "$lib/display-prefs.svelte";
  import GifImage from "./GifImage.svelte";
  import { identityStore } from "$lib/identity/identity.svelte";
  import {
    UserPlus,
    UserRoundMinus,
    MessageCircle,
    Users,
    Workflow,
    Ban,
    Copy,
    Pencil,
    UserRound,
    Mic,
    MicOff,
  } from "@lucide/svelte";
  import { refreshPhonebook } from "$lib/rooms.svelte";
  import { Badge } from "$lib/components/ui/badge";
  import { Tip } from "$lib/components/ui/tooltip";
  import { isMenuKey, longPress } from "$lib/actions/long-press";
  import { SELF_MENU, type SelfMenuAction } from "$lib/self-menu";
  import { clampMenu, menuFocusIndex } from "$lib/sidebar-rail";
  import type { Attachment } from "svelte/attachments";
  import { nameEffectStyle } from "$lib/name-effect";
  import { RELAY_TIP } from "$lib/copy";
  import { ScrollArea } from "$lib/components/ui/scroll-area";
  import {
    Drawer,
    DrawerContent,
    DrawerHeader,
    DrawerTitle,
  } from "$lib/components/ui/drawer";
  import UserProfileCard from "./UserProfileCard.svelte";
  import { openSettings } from "$lib/ui-state.svelte";
  import { NO_CALL_STATUS } from "$lib/call-status";
  import { ownCallStatus, peerCallStatus } from "$lib/call-status.svelte";
  import { currentVoiceChannel } from "$lib/transport/voice-channels";
  import { peersInCall } from "$lib/transport/voice-channel";
  import { stageCall } from "$lib/channel-ui";
  import { MENU_ITEM, MENU_PANEL } from "$lib/menu-item";
  import { isVoiceWithheld, setVoiceWithheld } from "$lib/transport/voice.svelte";
  import {
    canWithholdVoiceFrom,
    voiceWithholdRow,
    voiceWithholdTip,
  } from "$lib/voice-withhold-menu";

  interface Props {
    open: boolean;
    onToggle: () => void;
    onOpenDm?: (peerId: string) => void;
  }

  let { open, onToggle, onOpenDm }: Props = $props();

  interface User {
    did: string;
    peerId: string | null;
    name: string;
    avatarUrl: string | null;
    color: string | null;
    nameEffect: string | null;
    nameShimmer: boolean | null;
    nameGlow: boolean | null;
    gradient2: string | null;
    gradient3: string | null;
    tagText: string | null;
    tagTextColor: string | null;
    tagChipColor: string | null;
    isOnline: boolean;
    isConnecting: boolean;
    isSelf: boolean;
    /** A nickname resolved; false means the row shows a truncated DID. */
    named: boolean;
    isRelayed: boolean;
    inCall: boolean;
    sharing: boolean;
    /** What a call tile says they are doing there ("Playing Jeopardy"). */
    activity: string | null;
  }

  const roomUsers = $derived(transportState.roomUsers);
  const peers = $derived(transportState.peers);
  const peerNames = $derived(transportState.peerNames);
  const peerAvatars = $derived(transportState.peerAvatars);
  const peerColors = $derived(transportState.peerColors);
  const peerProfileMeta = $derived(transportState.peerProfileMeta);
  const peerRoomProfiles = $derived(transportState.peerRoomProfiles);
  const currentRoomProfile = $derived(transportState.roomCode?.startsWith("rd2_") ? transportState.roomCode : null);

  const selfDid = $derived(selfId());
  const ownDid = $derived(identityStore.did);

  $effect(() => {
    loadProfile();
    getRoomUsers();
  });

  // When each currently-connected peer id was first observed, so the grace
  // window below measures from the actual connect, not from whenever this
  // component happened to re-render.
  let connectedSince = $state(new Map<string, number>());
  $effect(() => {
    const nowTs = Date.now();
    const next = new Map(connectedSince);
    let changed = false;
    for (const p of peers) {
      if (!next.has(p)) {
        next.set(p, nowTs);
        changed = true;
      }
    }
    for (const p of [...next.keys()]) {
      if (!peers.includes(p)) {
        next.delete(p);
        changed = true;
      }
    }
    if (changed) connectedSince = next;
  });

  // A connected-but-unproven peer must downgrade from "online" to
  // "connecting" on its own once the grace window elapses, not only the
  // next time some other reactive input happens to change - so this needs
  // its own clock, not a derivation of state that only ticks on its own.
  // One that wakes only for that: a single timer to the earliest grace
  // window still running, and none at all while every connected peer is
  // proven. It used to tick twice a second for as long as the list was
  // mounted, rebuilding the roster and repainting every row each time.
  let now = $state(Date.now());
  $effect(() => {
    const at = nextGraceExpiry(
      connectedSince,
      transportState.provenPeers,
      now,
      PEER_PROOF_GRACE_MS
    );
    if (at === null) return;
    const timer = setTimeout(() => {
      now = Date.now();
    }, Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  });

  /** The order localeCompare gave, from one collator made once. */
  const byName = new Intl.Collator();

  /**
   * The rows as last built, by DID. A rebuild hands back the old object for
   * a row that came out the same (stable-rows.ts), so the list repaints, and
   * redraws avatars for, only the members something actually changed for.
   */
  let previousRows = new Map<string, User>();

  const users = $derived.by(() => {
    const allUsers: User[] = [];
    const rows = new Map<string, User>();
    // Who is in the call the stage shows for this room (channel-ui.ts).
    const stage = stageCall(transportState.roomCode, currentVoiceChannel());
    const stagePeers = new Set(
      stage
        ? peersInCall(transportState.callPeerRooms, transportState.callPeerVoiceChannels, stage)
        : []
    );

    // One pass over the connections instead of one per member: which
    // connected id, if any, each DID has. The first one wins, as find did.
    const connectedByDid = new Map<string, string>();
    for (const peerId of peers) {
      const did = peerIdToDid(peerId);
      if (!connectedByDid.has(did)) connectedByDid.set(did, peerId);
    }
    const connected = new Set(peers);

    for (const did of roomUsers) {
      const isSelf =
        did === selfDid || did === ownDid || did === selfPeerId();
      const connectedPeerId = connectedByDid.get(did);
      const mappedPeerId =
        connectedPeerId ??
        didToPeerId(did) ??
        (looksLikePeerId(did) ? did : null);
      // Which member of `peers` (if any) is this user's connected id -
      // libp2p's connectedPeers says nothing about whether a frame can
      // reach them, so "connected" and "proven" are checked separately
      // (libp2p-audit finding 1).
      const onlinePeerId = connectedPeerId ??
        (connected.has(did)
          ? did
          : mappedPeerId && connected.has(mappedPeerId)
            ? mappedPeerId
            : null);
      const proven = !!onlinePeerId && transportState.provenPeers.has(onlinePeerId);
      const connectedSinceMs = onlinePeerId
        ? connectedSince.get(onlinePeerId)
        : undefined;
      const { isOnline, isConnecting } = isSelf
        ? { isOnline: true, isConnecting: false }
        : derivePeerOnlineState(
            !!onlinePeerId,
            proven,
            connectedSinceMs,
            now,
            PEER_PROOF_GRACE_MS
          );
      const relayedPeerId = connectedPeerId ?? mappedPeerId;
      const userIsRelayed =
        !!relayedPeerId && isOnline && isRelayed(relayedPeerId);

      let name: string;
      let named = true;
      let avatarUrl: string | null = null;
      let color: string | null = null;
      let nameEffect: string | null = null;
      let nameShimmer: boolean | null = null;
      let nameGlow: boolean | null = null;
      let gradient2: string | null = null;
      let gradient3: string | null = null;
      let tagText: string | null = null;
      let tagTextColor: string | null = null;
      let tagChipColor: string | null = null;

      if (isSelf) {
        const own = getScopedProfile(currentRoomProfile);
        name = own.nickname || "You";
        avatarUrl = own.avatarUrl || null;
        color = own.color || null;
        nameEffect = own.nameEffect || null;
        nameShimmer = own.nameShimmer ?? null;
        nameGlow = own.nameGlow ?? null;
        gradient2 = own.gradient2 || null;
        gradient3 = own.gradient3 || null;
        tagText = own.tagText || null;
        tagTextColor = own.tagTextColor || null;
        tagChipColor = own.tagChipColor || null;
      } else {
        // roomUsers can carry a raw peerId while these maps are DID-keyed.
        const nameKey = peerIdToDid(did) || did;
        const scoped = currentRoomProfile ? peerRoomProfiles.get(currentRoomProfile)?.get(nameKey) ?? peerRoomProfiles.get(currentRoomProfile)?.get(did) : undefined;
        const known = scoped?.nickname || peerNames.get(nameKey) || peerNames.get(did);
        named = !!known;
        name = known || did.slice(0, 12);
        // A room profile is the whole presentation in this room: what it
        // lacks was cleared there, so the main profile never fills it in.
        avatarUrl = scoped
          ? scoped.pfpURL || null
          : peerAvatars.get(nameKey) || peerAvatars.get(did) || null;
        color =
          displayPrefs.showPeerNicknameColors
            ? (scoped ? scoped.color : peerColors.get(nameKey) || peerColors.get(did)) || null
            : null;
        // Name effect: respect showPeerNicknameColors like color does
        const meta = scoped ?? peerProfileMeta.get(nameKey) ?? peerProfileMeta.get(did);
        if (displayPrefs.showPeerNicknameColors) {
          nameEffect = meta?.nameEffect || null;
          nameShimmer = meta?.nameShimmer ?? null;
          nameGlow = meta?.nameGlow ?? null;
        }
        // The tag is content like the name, not decoration - it ignores the
        // colors pref.
        gradient2 = meta?.gradient2 || null;
        gradient3 = meta?.gradient3 || null;
        tagText = meta?.tagText || null;
        tagTextColor = meta?.tagTextColor || null;
        tagChipColor = meta?.tagChipColor || null;
      }

      // In the call this room's stage shows (stageCall): ours when it is in
      // this room, whichever voice channel, else the room's original call.
      // Presence is announced per peer, self via local state. Grouped
      // separately in the list, like a voice channel.
      const inCall = isSelf
        ? transportState.inCall &&
          transportState.callRoomCode === transportState.roomCode
        : (!!mappedPeerId && stagePeers.has(mappedPeerId)) || stagePeers.has(did);

      const status = !inCall
        ? NO_CALL_STATUS
        : isSelf
          ? ownCallStatus()
          : peerCallStatus(mappedPeerId, did, transportState.roomCode);

      const row = keepUnchanged(previousRows.get(did), {
        did,
        peerId: mappedPeerId,
        name,
        avatarUrl,
        color,
        nameEffect,
        nameShimmer,
        nameGlow,
        isOnline,
        isConnecting,
        isSelf,
        named,
        isRelayed: userIsRelayed,
        inCall,
        sharing: status.sharing,
        activity: status.activities[0]?.label ?? null,
        tagText,
        tagTextColor,
        tagChipColor,
        gradient2,
        gradient3,
      });
      rows.set(did, row);
      allUsers.push(row);
    }
    previousRows = rows;

    return allUsers.sort((a, b) => {
      if (a.isSelf && !b.isSelf) return -1;
      if (!a.isSelf && b.isSelf) return 1;
      if (a.isOnline && !b.isOnline) return -1;
      if (!a.isOnline && b.isOnline) return 1;
      if (a.isConnecting && !b.isConnecting) return -1;
      if (!a.isConnecting && b.isConnecting) return 1;
      // Rows without a nickname yet read as "did:key:z6Mk", and "d" sorted
      // them above most real names - strangers at the top of every list.
      // They belong under the people you can actually tell apart.
      if (a.named && !b.named) return -1;
      if (!a.named && b.named) return 1;
      return byName.compare(a.name, b.name);
    });
  });

  const inCallUsers = $derived(users.filter((u) => u.inCall));
  const onlineUsers = $derived(users.filter((u) => u.isOnline && !u.inCall));
  const offlineUsers = $derived(users.filter((u) => !u.isOnline && !u.inCall));

  let isMobile = $state(false);

  $effect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 639px)");
    const update = () => {
      isMobile = media.matches;
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  });

  function getInitials(name: string): string {
    return (name || "?").charAt(0).toUpperCase();
  }

  let userMenu = $state<{ user: User; x: number; y: number; keyboard?: boolean } | null>(null);
  /** The card a key opened the menu from: focus goes back to it. */
  let menuOpener: HTMLElement | null = null;
  /**
   * Who the member menu adds or removes. Offline members too: the phonebook
   * stores them by DID until they are next seen, and merges the rows then
   * (addToPhonebook).
   */
  const userMenuContact = $derived(
    userMenu ? (userMenu.user.peerId ?? userMenu.user.did) : ""
  );
  let selectedUserForProfile = $state<User | null>(null);

  function openUserMenu(e: MouseEvent | KeyboardEvent, user: User): void {
    // Your own card included: it opens its own menu (self-menu.ts). It used
    // to return here, and a right-click on it got the browser's.
    e.preventDefault();
    e.stopPropagation();
    // From the keyboard (the menu key, Shift+F10) there is no pointer: the
    // menu opens under the card, as it does for a held finger.
    const pointer = "clientX" in e && (e.clientX !== 0 || e.clientY !== 0);
    if (!pointer) {
      openUserMenuUnder(e.currentTarget as HTMLElement, user, true);
      return;
    }
    const pos = clampMenuPosition(e.clientX, e.clientY);
    menuOpener = null;
    userMenu = { user, x: pos.x, y: pos.y };
  }

  /** The menu under a card, for a hold or a key: there is no pointer to put it at. */
  function openUserMenuUnder(el: HTMLElement, user: User, keyboard = false): void {
    const rect = el.getBoundingClientRect();
    const pos = clampMenuPosition(rect.left + 8, rect.bottom + 4);
    menuOpener = keyboard ? el : null;
    userMenu = { user, x: pos.x, y: pos.y, keyboard };
  }

  /** Opened from the keyboard: focus goes into the menu, or Tab would leave it behind. */
  const focusFirstItem: Attachment<HTMLElement> = (el) => {
    if (userMenu?.keyboard) el.querySelector<HTMLElement>("button")?.focus();
  };

  function openProfileCard(user: User): void {
    selectedUserForProfile = user;
  }

  /** The phone's drawer, while the list is in one. */
  let drawerEl = $state<HTMLElement | null>(null);

  function clampMenuPosition(x: number, y: number): { x: number; y: number } {
    if (typeof window === "undefined") return { x, y };
    const menuWidth = 250;
    const menuHeight = 170;
    if (isMobile && drawerEl) {
      // Drawn inside the drawer, so placed and kept within it.
      const box = drawerEl.getBoundingClientRect();
      return clampMenu(
        x - box.left,
        y - box.top,
        { width: menuWidth, height: menuHeight },
        { width: box.width, height: box.height }
      );
    }
    let adjustedX = x;
    if (x + menuWidth > window.innerWidth) {
      adjustedX = x - menuWidth;
    }
    if (adjustedX < 0) adjustedX = 0;
    const adjustedY = Math.max(0, Math.min(y, window.innerHeight - menuHeight));
    return { x: adjustedX, y: adjustedY };
  }

  function closeUserMenu(): void {
    userMenu = null;
    menuOpener = null;
  }

  /** Arrows walk the menu; Escape and Tab close it, back to the card. */
  function onMenuKeydown(e: KeyboardEvent): void {
    if (e.key === "Tab" || e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      const opener = menuOpener;
      closeUserMenu();
      if (opener?.isConnected) opener.focus();
      return;
    }
    const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("button")];
    const i = menuFocusIndex(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (i === null) return;
    e.preventDefault();
    items[i].focus();
  }

  function runSelfAction(action: SelfMenuAction, user: User): void {
    closeUserMenu();
    if (action === "profile") openProfileCard(user);
    else if (action === "edit") openSettings("profile", currentRoomProfile);
    else
      void navigator.clipboard?.writeText(user.did).catch(() => {
        // Clipboard blocked: the ID is on the profile card to select by hand.
      });
  }

  async function handleAddToPhonebook(peerId: string): Promise<void> {
    await addToPhonebook(peerId);
    await refreshPhonebook();
    closeUserMenu();
  }

  async function handleRemoveFromPhonebook(peerId: string): Promise<void> {
    await removeFromPhonebook(peerId);
    await refreshPhonebook();
    closeUserMenu();
  }

  /** Soft block from the member menu: local, and undone the same way. */
  async function handleToggleBlock(user: User): Promise<void> {
    const did = peerIdToDid(user.did);
    closeUserMenu();
    try {
      if (isBlockedDid(did)) await unblockPerson(did);
      else await blockPerson(did, user.name ?? "");
    } catch (err) {
      console.warn("[block] could not change the block:", err);
    }
  }

  /**
   * Send this person none of your voice, or send it again. The call tile's
   * toggle and the same list: saved now, applied to a call in progress at
   * once and to the next one on join.
   */
  function handleVoiceWithheld(did: string, withheld: boolean): void {
    closeUserMenu();
    setVoiceWithheld(did, withheld);
  }

  async function handleOpenDm(peerId: string): Promise<void> {
    if (onOpenDm) {
      onOpenDm(peerId);
    } else {
      // No host to switch the view for us, so the panel: openDmConversation
      // only moves the transport, leaving the pane rendering the room it is
      // still keyed to and the DM invisible.
      await openDmPanel(peerId);
    }
    closeUserMenu();
  }
</script>

<svelte:window
  onclick={closeUserMenu}
  onkeydown={(e) => {
    if (e.key === "Escape") closeUserMenu();
  }}
/>

{#snippet UserItem(user: User)}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    role="button"
    tabindex="0"
    oncontextmenu={(e) => openUserMenu(e, user)}
    onclick={() => openProfileCard(user)}
    {@attach longPress((el) => openUserMenuUnder(el, user))}
    onkeydown={(e) => {
      if (isMenuKey(e)) {
        openUserMenu(e, user);
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openProfileCard(user);
      }
    }}
    class="flex items-center ml-2 gap-3 px-2 py-1.5 rounded-md transition-colors select-none [-webkit-touch-callout:none] {user.isSelf
      ? user.isOnline
        ? ''
        : 'opacity-60'
      : user.isOnline
        ? 'hover:bg-muted/50 cursor-pointer'
        : 'opacity-60 hover:bg-muted/30 cursor-pointer'}"
  >
    <div class="relative shrink-0 rounded-full">
      <div
        class="size-8 rounded-full overflow-hidden flex items-center justify-center text-xs font-semibold font-mono
          {user.isSelf
          ? 'bg-primary/20 text-primary'
          : 'bg-secondary text-secondary-foreground'}"
        style={user.color ? `color: ${user.color}` : ""}
      >
        {#if user.avatarUrl}
          <GifImage
            src={user.avatarUrl}
            alt={user.name}
            class="size-full object-cover"
            animate="hover"
          />
        {:else}
          <span class="initial">{getInitials(user.name)}</span>
        {/if}
      </div>
      <div
        class="absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-background {user.isOnline
          ? 'bg-green-500'
          : user.isConnecting
            ? 'bg-yellow-500'
            : 'bg-muted-foreground'}"
      ></div>
    </div>
    <div class="min-w-0 flex-1">
      {#if true}
        {@const effectStyle = nameEffectStyle(user.nameEffect ?? undefined, user.color ?? undefined, user.gradient2 ?? undefined, user.gradient3 ?? undefined, user.nameShimmer ?? undefined, user.nameGlow ?? undefined)}
        <div
          class="text-sm font-medium truncate {user.isSelf
            ? 'text-primary'
            : ''} flex items-center gap-1"
        >
          <!-- Effect on the NAME SPAN only. On the container, rainbow's
               hue-rotate is a filter and filters transform the whole
               subtree - the tag chip's colors rotated with it. -->
          <span
            class="truncate {effectStyle.class}"
            style={effectStyle.style || (user.color ? `color: ${user.color}` : "")}
          >{user.isSelf ? `${user.name} (You)` : user.name}</span>
          {#if user.tagText}
            <span
              class="shrink-0 rounded px-1 py-px font-mono text-[10px] font-semibold uppercase leading-4"
              style={`background-color: ${user.tagChipColor ?? "#e5e7eb"}; color: ${user.tagTextColor ?? "#000000"}`}
            >{user.tagText}</span>
          {/if}
          <!-- Relayed badge: always shown, not gated on showConnectionInfo.
               That setting controls only the floating panel on the right. -->
          {#if user.isRelayed}
            <Tip text={RELAY_TIP}>
              {#snippet children(props)}
                <button
                  {...props}
                  type="button"
                  aria-label="Relayed connection"
                  class="inline-flex shrink-0 cursor-help"
                >
                  <Workflow class="size-3 text-blue-500" />
                </button>
              {/snippet}
            </Tip>
          {/if}
        </div>
      {/if}
      <div class="text-xs truncate {user.inCall
          ? 'text-primary'
          : 'text-muted-foreground'}">
        {user.sharing
          ? "Sharing screen"
          : user.inCall
            ? (user.activity ?? "In call")
            : user.isOnline
              ? "Online"
              : user.isConnecting
                ? "Connecting"
                : "Offline"}
      </div>
    </div>
  </div>
{/snippet}

{#snippet SectionDivider(label: string, count: number)}
  <!-- The channel list's headings ("Text", "Voice"), with the count the way
       a voice channel gives its own; lined up with the avatars below. -->
  <div class="flex select-none items-baseline gap-1.5 px-4 pt-2 pb-1">
    <h3
      class="text-[11px] font-semibold {label === 'In call'
        ? 'text-primary'
        : 'text-muted-foreground'}"
    >
      {label}
    </h3>
    <span class="text-[11px] text-muted-foreground tabular-nums">{count}</span>
  </div>
{/snippet}

{#snippet UserListContent()}
  <div class="p-2 space-y-1">
    {#if users.length === 0}
      <div class="select-none text-center py-8 text-sm text-muted-foreground">
        No users in this room
      </div>
    {:else}
      {#if inCallUsers.length > 0}
        <div class="rounded-lg border border-primary/20 bg-primary/5 pb-1 mb-2">
          {@render SectionDivider("In call", inCallUsers.length)}
          {#each inCallUsers as user (user.did)}
            {@render UserItem(user)}
          {/each}
        </div>
      {/if}
      {#if onlineUsers.length > 0}
        {@render SectionDivider("Online", onlineUsers.length)}
        {#each onlineUsers as user (user.did)}
          {@render UserItem(user)}
        {/each}
      {/if}
      {#if offlineUsers.length > 0}
        <div class="pt-1">
          {@render SectionDivider("Offline", offlineUsers.length)}
          {#each offlineUsers as user (user.did)}
            {@render UserItem(user)}
          {/each}
        </div>
      {/if}
    {/if}
  </div>
{/snippet}

{#snippet UserMenu()}
  {#if userMenu}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      role="menu"
      tabindex="-1"
      data-vaul-no-drag
      class="{isMobile ? 'absolute' : 'fixed'} z-50 min-w-48 select-none {MENU_PANEL}"
      style="top: {userMenu.y}px; left: {userMenu.x}px"
      {@attach focusFirstItem}
      onkeydown={onMenuKeydown}
      onclick={(e) => e.stopPropagation()}
      oncontextmenu={(e) => e.preventDefault()}
    >
      {#if userMenu.user.isSelf}
        {@const self = userMenu.user}
        {#each SELF_MENU as item (item.action)}
          {@const Icon = item.action === "profile" ? UserRound : item.action === "edit" ? Pencil : Copy}
          <button
            type="button"
            role="menuitem"
            class={MENU_ITEM}
            onclick={() => runSelfAction(item.action, self)}
          >
            <Icon />
            {item.label}
          </button>
        {/each}
      {:else}
        {@const member = userMenu.user}
        <!-- Never "unavailable": an offline member is reached by DID, and the
             DM itself warns when it will only land while both are online.
             The items and their order are a call tile's and the chat's. -->
        <button
          type="button"
          role="menuitem"
          class={MENU_ITEM}
          onclick={() => handleOpenDm(member.peerId ?? member.did)}
        >
          <MessageCircle />
          Message
        </button>
        <button
          type="button"
          role="menuitem"
          class={MENU_ITEM}
          onclick={() => {
            closeUserMenu();
            openProfileCard(member);
          }}
        >
          <UserRound />
          View profile
        </button>
        {#if !isInPhonebook(userMenuContact)}
          <button
            type="button"
            role="menuitem"
            class={MENU_ITEM}
            onclick={() => handleAddToPhonebook(userMenuContact)}
          >
            <UserPlus />
            Add to phonebook
          </button>
        {:else}
          <button
            type="button"
            role="menuitem"
            class="{MENU_ITEM} text-destructive"
            onclick={() => handleRemoveFromPhonebook(userMenuContact)}
          >
            <UserRoundMinus />
            Remove from phonebook
          </button>
        {/if}
        <!-- The call tile's toggle, reachable outside a call: rows keyed by
             a bare peer id resolve to their DID when one is bound. -->
        {@const memberDid = peerIdToDid(member.did)}
        {@const withhold = voiceWithholdRow(
          isVoiceWithheld(memberDid),
          canWithholdVoiceFrom(memberDid, selfId())
        )}
        {#if withhold}
          {@const withheld = withhold.action === "send-voice"}
          <Tip side="right" text={voiceWithholdTip(withheld)}>
            {#snippet children(props)}
              <button
                {...props}
                type="button"
                role="menuitem"
                class={MENU_ITEM}
                onclick={() => handleVoiceWithheld(memberDid, !withheld)}
              >
                {#if withheld}<Mic />{:else}<MicOff />{/if}
                {withhold.label}
              </button>
            {/snippet}
          </Tip>
        {/if}
        {#if userMenu.user.did.startsWith("did:")}
          {@const blocked = isBlockedDid(userMenu.user.did)}
          {@const user = userMenu.user}
          <Tip
            side="right"
            text={blocked
            ? "Let their DMs, messages and voice through again"
            : "Refuse their DMs, fold their messages, mute them in calls and send them none of your voice. Only on this device; they are not told."}
          >
            {#snippet children(props)}
              <button
                {...props}
                type="button"
                role="menuitem"
                class="{MENU_ITEM} {blocked ? '' : 'text-destructive'}"
                onclick={() => handleToggleBlock(user)}
              >
                <Ban />
                {blocked ? "Unblock" : "Block"}
              </button>
            {/snippet}
          </Tip>
        {/if}
      {/if}
    </div>
  {/if}
{/snippet}

{#if isMobile}
  <Drawer {open} onOpenChange={onToggle} direction="bottom">
    <DrawerContent bind:ref={drawerEl} class="bg-card text-card-foreground overflow-hidden h-2/3">
      <DrawerHeader class="px-4 py-3 border-b border-border shrink-0">
        <DrawerTitle class="m-auto font-semibold flex items-center gap-2">
          <Users class="size-4 text-muted-foreground" />
          Users
          <Badge variant="secondary" class="text-muted-foreground"
            >{users.length}</Badge
          >
        </DrawerTitle>
      </DrawerHeader>
      <ScrollArea class="flex-1 min-h-0 overflow-y-auto">
        {@render UserListContent()}
      </ScrollArea>
      <!-- In here, not beside: the drawer covers what is under it and takes
           every tap outside it, so a menu left there is neither seen nor
           pressed. -->
      {@render UserMenu()}
    </DrawerContent>
  </Drawer>
{:else if open}
  <!-- No heading row of its own: the chat header beside it already says
       how many members there are, and the sections say who is where. -->
  <aside
    aria-label="Members"
    class="w-60 border-l border-border bg-background flex flex-col h-full shrink-0"
  >
    <ScrollArea class="flex-1 min-h-0">
      {@render UserListContent()}
    </ScrollArea>
  </aside>
{/if}

{#if !isMobile}
  {@render UserMenu()}
{/if}

{#if selectedUserForProfile}
  <UserProfileCard
    open={!!selectedUserForProfile}
    onOpenChange={(open) => {
      if (!open) selectedUserForProfile = null;
    }}
    did={selectedUserForProfile.did}
    name={selectedUserForProfile.name}
    avatarUrl={selectedUserForProfile.avatarUrl ?? undefined}
    color={selectedUserForProfile.color ?? undefined}
    roomCode={currentRoomProfile}
    onEdit={() => openSettings("profile", currentRoomProfile)}
    onMessage={() => {
      // Offline members too: their DID opens the conversation, and the DM
      // itself says if it will only land while you are both online.
      const target = selectedUserForProfile!.peerId ?? selectedUserForProfile!.did;
      selectedUserForProfile = null;
      handleOpenDm(target);
    }}
    onTogglePhonebook={() => {
      const contact = selectedUserForProfile!.peerId ?? selectedUserForProfile!.did;
      if (isInPhonebook(contact)) handleRemoveFromPhonebook(contact);
      else handleAddToPhonebook(contact);
    }}
    inPhonebook={isInPhonebook(
      selectedUserForProfile.peerId ?? selectedUserForProfile.did
    )}
  />
{/if}
