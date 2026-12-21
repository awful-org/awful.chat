<script lang="ts">
  import { blocks } from "$lib/blocks.svelte";
  import { unblockPerson } from "$lib/transport/dm.svelte";
import { Label } from "$lib/components/ui/label";
import { shortcutKeys, shortcutLabel } from "$lib/platform";
import { onDestroy } from "svelte";
import {
  bindKeys,
  captureResult,
  keybindCapture,
  keybinds,
  setKeybind,
  type KeybindAction,
} from "$lib/keybinds.svelte";
import { Switch } from "$lib/components/ui/switch";
import {
  notifyState,
  setHidePreview,
  setMessageSoundsEnabled,
  setDmCallAlerts,
  setNotificationsEnabled,
} from "$lib/notify.svelte";
import { pushPrefs, setPushEnabled, pushState } from "$lib/push.svelte";
import {
  mediaPrefs,
  setGifAutoplay,
  setAutoDownloadMedia,
  setExternalMedia,
  setStripMetadata,
} from "$lib/media-prefs.svelte";
import {
  displayPrefs,
  setCallChatBeside,
  setChatFontFamily,
  setChatFontSize,
  setItalicOwnName,
  setShowConnectionInfo,
  setAvatarTint,
  setCallPip,
  setShareCallStatus,
  setShowScreenShareBanner,
  setShowPeerNicknameColors,
  setSidebarCollapsed,
  setShowRoomProfileInSidebar,
} from "$lib/display-prefs.svelte";
import { typingPrefs, setSendTyping } from "$lib/typing.svelte";
import { Slider } from "$lib/components/ui/slider";
import { Input } from "$lib/components/ui/input";
import { Button } from "$lib/components/ui/button";
import {
  FONT_STACKS,
  MAX_CHAT_FONT_SIZE,
  MIN_CHAT_FONT_SIZE,
  resolveChatFontStack,
  sanitizeFontFamily,
} from "$lib/chat-font";

/**
 * Where the switch the BROWSER is holding actually lives. A blocked site
 * permission cannot be undone from inside the page, so the only useful thing
 * to show is the path - and a path is only useful if it names the browser the
 * reader is actually holding.
 */
function permissionPath(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/Firefox\//.test(ua)) {
    return "Firefox: the padlock in the address bar, then Clear permission.";
  }
  if (/Edg\//.test(ua)) {
    return "Edge: the padlock in the address bar, then Permissions for this site.";
  }
  if (/Chrome|Chromium|CriOS/.test(ua)) {
    return "Chrome: the icon at the left of the address bar, then Notifications.";
  }
  if (/Safari\//.test(ua)) {
    return "Safari: Settings, then Websites, then Notifications.";
  }
  return "Look for notification permissions in this site's settings.";
}

/** Two lines: the desktop dialog is a fixed height, mobile is a drawer. */
const PREVIEW_LINES = [
  { name: "ana", text: "did the relay come back up? mailbox drained, nothing lost this time" },
  { name: "you", text: "yes - reconnected clean, 0x1f4a9 renders fine at this size 💩" },
] as const;

const previewStack = $derived(resolveChatFontStack(displayPrefs.chatFontFamily));

let customFamily = $state("");
let localFonts = $state<string[]>([]);
let loadingFonts = $state(false);
let fontsError = $state<string | null>(null);

// Feature-detected, not assumed. `queryLocalFonts` is Chromium-on-desktop only:
// Firefox and Safari have never implemented it, and Chrome on Android does not
// either. So the typed field above is the mechanism and this is the shortcut.
//
// Typed here rather than in vite-env.d.ts because that file is a global script,
// where `declare global` cannot augment `Window`, and one call site does not
// justify reshaping the ambient types.
type LocalFont = { family: string };
const queryLocalFonts = (
  globalThis as unknown as {
    queryLocalFonts?: () => Promise<LocalFont[]>;
  }
).queryLocalFonts;
const canQueryLocalFonts = typeof queryLocalFonts === "function";

function applyCustomFamily(): void {
  const safe = sanitizeFontFamily(customFamily);
  if (safe === null) return;
  setChatFontFamily(safe);
  customFamily = "";
}

async function loadLocalFonts(): Promise<void> {
  loadingFonts = true;
  fontsError = null;
  try {
    // MUST run from a click: the API throws SecurityError without a real user
    // gesture, and the first call prompts for permission.
    const faces = await queryLocalFonts!();
    // One entry per FACE, so Menlo Regular/Bold/Italic all report family
    // "Menlo". Dedupe to families, which is what font-family takes.
    const families = [...new Set(faces.map((f) => f.family))]
      .filter((f) => sanitizeFontFamily(f) !== null)
      .sort((a, b) => a.localeCompare(b));
    localFonts = families;
    if (families.length === 0) {
      fontsError = "The browser returned no fonts. Type a name instead.";
    }
  } catch {
    // Denial is a normal answer, not a failure worth a stack trace.
    fontsError = "No permission to list fonts. Type a name instead.";
  } finally {
    loadingFonts = false;
  }
}
  // Brave exposes navigator.brave; the hint below names its setting.
  const isBrave =
    typeof navigator !== "undefined" && "brave" in navigator;

const BIND_ROWS = [
  {
    action: "mute",
    title: "Mute microphone",
    does: "Press once to mute, again to unmute.",
  },
  {
    action: "deafen",
    title: "Deafen",
    does: "Mutes your microphone and what you hear. Press again to undo both.",
  },
] as const;

/** One line under a row: why a key was refused, or what a new bind displaced. */
let bindNotes = $state<{ action: KeybindAction; text: string; bad: boolean } | null>(null);
// The key that just completed a bind. Its keyup must not click the button
// that has focus, or Space would start the next capture straight away.
let boundCode: string | null = null;

function toggleCapture(action: KeybindAction, button: HTMLElement): void {
  bindNotes = null;
  boundCode = null;
  if (keybindCapture.action === action) {
    keybindCapture.action = null;
    return;
  }
  // Safari does not focus a button on click, and the blur is what cancels.
  // Focused before the capture starts: moving focus here blurs the other
  // row's button, and that blur must not cancel this one.
  button.focus();
  keybindCapture.action = action;
}

function cancelCapture(): void {
  keybindCapture.action = null;
}

function clearBind(action: KeybindAction): void {
  bindNotes = null;
  keybindCapture.action = null;
  setKeybind(action, null);
}

function captureKey(e: KeyboardEvent): void {
  const action = keybindCapture.action;
  if (!action) return;
  // Captured at the window: this key is the bind's alone, so Escape does not
  // also close this dialog and a refused Mod+K does not open the palette.
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  const result = captureResult(e);
  if (result.kind === "wait") return;
  if (result.kind === "cancel") {
    cancelCapture();
    return;
  }
  if (result.kind === "refused") {
    bindNotes = { action, text: result.reason, bad: true };
    return;
  }
  const displaced = setKeybind(action, result.bind);
  const lost = BIND_ROWS.find((r) => r.action === displaced);
  bindNotes = lost
    ? { action, text: `${lost.title} had this key, so it is not set now.`, bad: false }
    : null;
  boundCode = e.code;
  cancelCapture();
}

function captureKeyUp(e: KeyboardEvent): void {
  if (boundCode === null || e.code !== boundCode) return;
  boundCode = null;
  e.preventDefault();
  e.stopPropagation();
}

function capturePointerDown(e: PointerEvent): void {
  const action = keybindCapture.action;
  if (!action) return;
  const target = e.target as Element | null;
  if (target?.closest?.(`[data-keybind="${action}"]`)) return;
  cancelCapture();
}

// Closing Settings (or switching tab) mid-capture must hand the keys back.
onDestroy(cancelCapture);
</script>

<svelte:window
  onkeydowncapture={captureKey}
  onkeyupcapture={captureKeyUp}
  onpointerdowncapture={capturePointerDown}
  onblur={cancelCapture}
/>

<div class="flex flex-col gap-6">
<!-- Notifications Section -->
<div
  class="flex flex-col gap-4 p-4 bg-muted/30 rounded-lg border border-border/50"
>
  <div class="flex items-center gap-2">
    <div class="w-1 h-4 bg-primary rounded-full"></div>
    <Label
      class="select-none text-xs font-mono text-muted-foreground uppercase tracking-wider"
      >Notifications</Label
    >
  </div>
  {#if notifyState.supported}
    <div class="flex items-center justify-between gap-3">
      <div class="flex flex-col gap-1 min-w-0">
        <span class="text-xs font-mono">Notify me about new messages</span>
        <span class="text-xs font-mono text-muted-foreground leading-relaxed">
          For any conversation you are not reading, whether the app is on
          screen or not.
        </span>
      </div>
      <Switch
        aria-label="Notify me about new messages"
        checked={notifyState.enabled}
        onCheckedChange={(checked) => setNotificationsEnabled(checked)}
      />
    </div>
    {#if notifyState.permission === "denied"}
      <p class="text-xs font-mono text-muted-foreground leading-relaxed">
        Your browser is blocking notifications for this site, and only the
        browser can unblock them. {permissionPath()}
      </p>
    {/if}
  {:else}
    <!-- Rendered rather than hidden: a phone that cannot notify is exactly
         the device whose owner needs to be told why, and what to do. -->
    <p class="text-xs font-mono text-muted-foreground leading-relaxed">
      This browser will not show notifications for a page. On iPhone and iPad
      only an installed app can: tap Share, then "Add to Home Screen", and open
      Awful.chat from there.
    </p>
  {/if}
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Wake this device for new messages</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        The relay learns a push address for this device and tells it when you
        have mail waiting, never what the mail says.
      </span>
    </div>
    <Switch
      aria-label="Wake this device for new messages"
      checked={pushPrefs.enabled}
      onCheckedChange={(checked) => setPushEnabled(checked)}
    />
  </div>
  {#if pushPrefs.enabled && pushState.status === "unavailable"}
    <p class="text-xs font-mono text-amber-500 leading-relaxed">
      {#if pushState.reason === "push-service" || pushState.reason === "unsupported"}
        {#if isBrave}
          This browser cannot reach a push service. Brave ships with it off:
          turn on "Use Google services for push messaging" under Privacy and
          security in Brave's settings (brave://settings/privacy), then
          reload.
        {:else if pushState.reason === "unsupported"}
          This browser has no Web Push, so this device is only notified while
          the app is open.
        {:else}
          This browser cannot reach a push service, so this device is only
          notified while the app is open.
        {/if}
      {:else if pushState.reason === "permission"}
        Waking this device needs notification permission first: turn on
        "Notify me about new messages" above.
      {:else if pushState.reason === "relay-off"}
        This relay does not offer push, so this device is only notified while
        the app is open. The operator can enable it with PUSH_ENABLED.
      {:else if pushState.reason === "relay"}
        The relay refused the push registration. Notifications still work
        while the app is open.
      {:else}
        Push registration failed. Notifications still work while the app is
        open.
      {/if}
    </p>
  {/if}
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Hide message text on the lock screen</span
      >
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Notifications say who wrote and not what they wrote, for a phone that
        gets read over your shoulder.
      </span>
    </div>
    <Switch
      aria-label="Hide message text on the lock screen"
      checked={notifyState.hidePreview}
      onCheckedChange={(checked) => setHidePreview(checked)}
    />
  </div>
  <!-- Sounds need no notification permission, so they are not behind the
       supported gate. -->
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Message sounds</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Stays quiet while you are reading that conversation with the window
        focused.
      </span>
    </div>
    <Switch
      aria-label="Message sounds"
      checked={notifyState.soundsEnabled}
      onCheckedChange={(checked) => setMessageSoundsEnabled(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-4">
    <div class="flex flex-col gap-1">
      <span class="text-xs font-mono">Incoming DM calls</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Ring for direct calls and show an answer dialog when you're outside the DM.
      </span>
    </div>
    <Switch
      aria-label="Incoming DM calls"
      checked={notifyState.dmCallAlerts}
      onCheckedChange={setDmCallAlerts}
    />
  </div>
</div>

<!-- Appearance Section -->
<div
  class="flex flex-col gap-4 p-4 bg-muted/30 rounded-lg border border-border/50"
>
  <div class="flex items-center gap-2">
    <div class="w-1 h-4 bg-primary rounded-full"></div>
    <Label
      class="select-none text-xs font-mono text-muted-foreground uppercase tracking-wider"
      >Appearance</Label
    >
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Auto-play GIFs in chat</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Off shows a still preview that plays while you hover it. Avatars in
        lists always wait for a hover, and in calls they play while that
        person is speaking.
      </span>
    </div>
    <Switch
      aria-label="Auto-play GIFs in chat"
      checked={mediaPrefs.gifAutoplay}
      onCheckedChange={(checked) => setGifAutoplay(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Show room profile in the sidebar</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        When you are viewing a chat room, the bottom-left profile card shows
        that room's profile. Direct messages continue to use your main profile.
      </span>
    </div>
    <Switch
      aria-label="Show room profile in the sidebar"
      checked={displayPrefs.showRoomProfileInSidebar}
      onCheckedChange={(checked) => setShowRoomProfileInSidebar(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">External previews and media</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        On by default. Sends message links to the relay for previews and loads images, GIFs and avatars from their hosts, disclosing your IP address. Turn off to block these requests; local attachments still work.
      </span>
    </div>
    <Switch aria-label="External previews and media" checked={mediaPrefs.externalMedia} onCheckedChange={setExternalMedia} />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Show when I'm typing</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Rooms and direct messages see "is typing…" while you write. Off stops
        telling them; you still see when others are typing.
      </span>
    </div>
    <Switch
      aria-label="Show when I'm typing"
      checked={typingPrefs.sendTyping}
      onCheckedChange={(checked) => setSendTyping(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Auto-download media</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Fetch images, videos and audio from peers as soon as they appear,
        instead of waiting for a Download click. Uses more bandwidth.
      </span>
    </div>
    <Switch
      aria-label="Auto-download media"
      checked={mediaPrefs.autoDownloadMedia}
      onCheckedChange={(checked) => setAutoDownloadMedia(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Strip metadata from files I send</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Location, camera and dates come off photos, videos and audio. PDFs
        and documents go as they are.
      </span>
    </div>
    <Switch
      aria-label="Strip metadata from files I send"
      checked={mediaPrefs.stripMetadata}
      onCheckedChange={(checked) => setStripMetadata(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Italicize my name</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Only affects your view of the chat.
      </span>
    </div>
    <Switch
      aria-label="Italicize my name"
      checked={displayPrefs.italicOwnName}
      onCheckedChange={(checked) => setItalicOwnName(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Show others' nickname colors</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Off keeps every remote name in the default color and hides the
        initials tint. Your own color still shows to you.
      </span>
    </div>
    <Switch
      aria-label="Show others' nickname colors"
      checked={displayPrefs.showPeerNicknameColors}
      onCheckedChange={(checked) => setShowPeerNicknameColors(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Collapse the sidebar</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Shrinks the room list to an icon rail. {shortcutLabel(["Mod", "B"])} toggles it too.
        Pinned plugin widgets hide while it is collapsed. No effect on a phone.
      </span>
    </div>
    <Switch
      aria-label="Collapse the sidebar"
      checked={displayPrefs.sidebarCollapsed}
      onCheckedChange={(checked) => setSidebarCollapsed(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Chat beside the call</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        In a call the video sits on the left and the chat is a column on the
        right, instead of a band above the messages. No effect on a phone.
      </span>
    </div>
    <Switch
      aria-label="Chat beside the call"
      checked={displayPrefs.callChatBeside}
      onCheckedChange={(checked) => setCallChatBeside(checked)}
    />
  </div>
</div>

<!-- Chat text Section -->
<div
  data-setting="chatText" tabindex="-1"
  class="flex flex-col gap-4 p-4 bg-muted/30 rounded-lg border border-border/50"
>
  <div class="flex items-center gap-2">
    <div class="w-1 h-4 bg-primary rounded-full"></div>
    <Label
      class="select-none text-xs font-mono text-muted-foreground uppercase tracking-wider"
      >Chat text</Label
    >
  </div>

  <div class="flex flex-col gap-2">
    <div class="flex items-center justify-between">
      <span class="text-xs font-mono text-muted-foreground">Size</span>
      <span class="text-xs font-mono tabular-nums text-green-400"
        >{displayPrefs.chatFontSize}px</span
      >
    </div>
    <Slider
      aria-label="Chat font size"
      type="single"
      value={displayPrefs.chatFontSize}
      min={MIN_CHAT_FONT_SIZE}
      max={MAX_CHAT_FONT_SIZE}
      step={1}
      onValueChange={(v) => setChatFontSize(v)}
      class="w-full **:data-[orientation=vertical]:h-full"
    />
  </div>

  <div class="flex flex-col gap-2">
    <span class="text-xs font-mono text-muted-foreground">Font</span>
    <!--
      Each option renders in its own family, so you can see whether a stack
      actually resolved on this machine. That is a better answer than a dropdown
      of names, and it needs no permission prompt.
    -->
    <div class="flex flex-wrap items-center gap-1.5">
      {#each FONT_STACKS as entry (entry.id)}
        <button
          type="button"
          onclick={() => setChatFontFamily(entry.id)}
          aria-pressed={displayPrefs.chatFontFamily === entry.id}
          style="font-family: {entry.stack}"
          class="cursor-pointer rounded-full border px-2.5 py-1 text-xs transition-colors {displayPrefs.chatFontFamily ===
          entry.id
            ? 'border-primary bg-primary/10'
            : 'border-border hover:border-primary/40'}"
        >
          {entry.label}
        </button>
      {/each}
    </div>
  </div>

  <div class="flex flex-col gap-2">
    <span class="text-xs font-mono text-muted-foreground"
      >Or name a font installed on this device</span
    >
    <div class="flex items-center gap-2">
      <Input
        aria-label="Font installed on this device"
        value={customFamily}
        placeholder="Consolas, Inter, Comic Sans MS…"
        oninput={(e) => (customFamily = e.currentTarget.value)}
        onkeydown={(e) => {
          if (e.key === "Enter") applyCustomFamily();
        }}
        class="h-8 text-xs"
      />
      <Button
        variant="outline"
        size="sm"
        class="h-8 shrink-0 text-xs"
        disabled={sanitizeFontFamily(customFamily) === null}
        onclick={applyCustomFamily}
      >
        Use
      </Button>
    </div>
    {#if localFonts.length > 0}
      <!--
        Populated only after a click, because queryLocalFonts needs a real user
        gesture and asks the user's permission.
      -->
      <div class="flex flex-wrap items-center gap-1.5">
        {#each localFonts as family (family)}
          <button
            type="button"
            onclick={() => setChatFontFamily(family)}
            aria-pressed={displayPrefs.chatFontFamily === family}
            style="font-family: '{family}'"
            class="cursor-pointer rounded-full border px-2.5 py-1 text-xs transition-colors {displayPrefs.chatFontFamily ===
            family
              ? 'border-primary bg-primary/10'
              : 'border-border hover:border-primary/40'}"
          >
            {family}
          </button>
        {/each}
      </div>
    {:else if canQueryLocalFonts}
      <Button
        variant="outline"
        size="sm"
        class="h-8 self-start text-xs"
        disabled={loadingFonts}
        onclick={loadLocalFonts}
      >
        {loadingFonts ? "Asking…" : "List my installed fonts"}
      </Button>
    {:else}
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        This browser cannot list your fonts, so type the name instead. Any font
        installed on this device works.
      </span>
    {/if}
    {#if fontsError}
      <span class="text-xs font-mono text-destructive">{fontsError}</span>
    {/if}
  </div>

  <!--
    The preview declares the SAME two custom properties the real chat container
    does, so it is structurally identical to production rather than an
    approximation of it. The name-above-message, avatar-indented shape matches
    ChatView/MsgRender's own layout (finding: a single inline "name: text" row
    let a size look fine here and cramped in real chat, since real messages
    wrap under an indent this preview never showed). Kept to two lines: the
    desktop dialog has a fixed height and the mobile path is a bottom drawer.
  -->
  <div
    style="--chat-font-size: {displayPrefs.chatFontSize}px; --chat-font-family: {previewStack}"
    class="rounded-md border border-border bg-background p-3 font-(family-name:--chat-font-family)"
  >
    <div class="flex flex-col gap-3">
      {#each PREVIEW_LINES as line (line.name)}
        <div class="flex gap-2.5">
          <div
            class="size-8 shrink-0 rounded-full bg-muted flex items-center justify-center text-[10px] font-semibold text-muted-foreground"
          >
            <span class="initial">{line.name.slice(0, 2).toUpperCase()}</span>
          </div>
          <div class="min-w-0 flex flex-col">
            <span
              class="text-(length:--chat-font-size) font-medium text-primary"
              >{line.name}</span
            >
            <span
              class="text-(length:--chat-font-size) leading-normal text-foreground wrap-break-word"
              >{line.text}</span
            >
          </div>
        </div>
      {/each}
    </div>
  </div>
</div>

<!-- Calls Section -->
<div
  class="flex flex-col gap-4 p-4 bg-muted/30 rounded-lg border border-border/50"
>
  <div class="flex items-center gap-2">
    <div class="w-1 h-4 bg-primary rounded-full"></div>
    <Label
      class="select-none text-xs font-mono text-muted-foreground uppercase tracking-wider"
      >Calls</Label
    >
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Show what I'm doing in calls</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Tells everyone in the room when you share your screen or are in an
        app or a watch party, as a badge by your name. Off, none of it is
        sent. People in your call can still see the share itself, and who is
        in a party or an app with them.
      </span>
    </div>
    <Switch
      aria-label="Show what I'm doing in calls"
      checked={displayPrefs.shareCallStatus}
      onCheckedChange={(checked) => setShareCallStatus(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Show screen-sharing banner</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Shows the "You're presenting" banner and Stop sharing button over
        your focused screen share.
      </span>
    </div>
    <Switch
      aria-label="Show screen-sharing banner"
      checked={displayPrefs.showScreenShareBanner}
      onCheckedChange={(checked) => setShowScreenShareBanner(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Automatic picture-in-picture</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Floats the call by itself when you open another room or DM, and the
        call or a playing video in the browser's own window when you switch
        tabs (Chrome). Off, nothing floats until you press a
        picture-in-picture button. Also in the call's right-click menu.
      </span>
    </div>
    <Switch
      aria-label="Automatic picture-in-picture"
      checked={displayPrefs.callPip}
      onCheckedChange={(checked) => setCallPip(checked)}
    />
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Tint tiles from avatars</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Fills a camera-off tile with the average color of that person's
        picture, with a little grain over it. Off leaves the tile plain.
      </span>
    </div>
    <Switch
      aria-label="Tint tiles from avatars"
      checked={displayPrefs.avatarTint}
      onCheckedChange={(checked) => setAvatarTint(checked)}
    />
  </div>
</div>

<!-- Call keys Section -->
<div
  class="flex flex-col gap-4 p-4 bg-muted/30 rounded-lg border border-border/50"
>
  <div class="flex items-center gap-2">
    <div class="w-1 h-4 bg-primary rounded-full"></div>
    <Label
      class="select-none text-xs font-mono text-muted-foreground uppercase tracking-wider"
      >Call keys</Label
    >
  </div>
  <span class="text-xs font-mono text-muted-foreground leading-relaxed">
    Click a key, then press the one you want. These work during a call while
    the Awful.chat window is focused: a web page cannot see keys pressed in
    other windows.
  </span>
  {#each BIND_ROWS as row (row.action)}
    {@const bind = keybinds[row.action]}
    {@const waiting = keybindCapture.action === row.action}
    <div class="flex items-center justify-between gap-3">
      <div class="flex flex-col gap-1 min-w-0">
        <span class="text-xs font-mono">{row.title}</span>
        <span class="text-xs font-mono text-muted-foreground leading-relaxed">
          {row.does}
        </span>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          data-keybind={row.action}
          data-setting={row.action}
          aria-label={waiting
            ? `${row.title} key: press a key, or Escape to cancel`
            : bind
              ? `${row.title} key: ${shortcutLabel(bindKeys(bind))}. Change`
              : `${row.title} key: not set. Set`}
          aria-pressed={waiting}
          onclick={(e) => toggleCapture(row.action, e.currentTarget)}
          onblur={() => {
            if (keybindCapture.action === row.action) cancelCapture();
          }}
          class="shrink-0 cursor-pointer rounded-md border px-3 py-1.5 text-xs font-mono hover:bg-muted {waiting
            ? 'border-primary bg-primary/10'
            : 'border-border'}"
        >
          {#if waiting}
            Press a key…
          {:else if bind}
            <span class="inline-flex items-center gap-1">
              {#each shortcutKeys(bindKeys(bind)) as key, i (i)}<kbd
                  class="rounded border border-border px-1">{key}</kbd
                >{/each}
            </span>
          {:else}
            Not set
          {/if}
        </button>
        {#if bind}
          <button
            type="button"
            aria-label="Clear the {row.title} key"
            onclick={() => clearBind(row.action)}
            class="shrink-0 cursor-pointer rounded-md border border-border px-3 py-1.5 text-xs font-mono hover:bg-muted"
          >
            Clear
          </button>
        {/if}
      </div>
    </div>
    {#if bindNotes?.action === row.action}
      <p
        role="status"
        class="text-xs font-mono leading-relaxed {bindNotes.bad
          ? 'text-destructive'
          : 'text-muted-foreground'}"
      >
        {bindNotes.text}
      </p>
    {/if}
  {/each}
</div>

<!-- Blocked people: undone here as well as from their profile card. -->
<div
  data-setting="blocked" tabindex="-1"
  class="flex flex-col gap-4 p-4 bg-muted/30 rounded-lg border border-border/50"
>
  <div class="flex items-center gap-2">
    <div class="w-1 h-4 bg-primary rounded-full"></div>
    <Label
      class="select-none text-xs font-mono text-muted-foreground uppercase tracking-wider"
      >Blocked people</Label
    >
  </div>
  <span class="text-xs font-mono text-muted-foreground leading-relaxed">
    Their DMs are refused, their messages folded, they are muted in calls and
    get none of your voice. Only on this device; they are not told.
  </span>
  {#if blocks.entries.length}
    <ul class="flex flex-col gap-2">
      {#each blocks.entries as entry (entry.did)}
        <li class="flex items-center justify-between gap-3">
          <div class="flex min-w-0 flex-col">
            <span class="truncate text-xs font-mono">{entry.name || "Unnamed"}</span>
            <span class="truncate text-[11px] font-mono text-muted-foreground" title={entry.did}>{entry.did}</span>
          </div>
          <button
            type="button"
            class="shrink-0 cursor-pointer rounded-md border border-border px-3 py-1.5 text-xs font-mono hover:bg-muted"
            onclick={() => void unblockPerson(entry.did)}
          >
            Unblock
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <span class="text-xs font-mono text-muted-foreground">Nobody is blocked.</span>
  {/if}
</div>

<!-- Debug Section -->
<div
  class="flex flex-col gap-4 p-4 bg-muted/30 rounded-lg border border-border/50"
>
  <div class="flex items-center gap-2">
    <div class="w-1 h-4 bg-primary rounded-full"></div>
    <Label
      class="select-none text-xs font-mono text-muted-foreground uppercase tracking-wider"
      >Debug</Label
    >
  </div>
  <div class="flex items-center justify-between gap-3">
    <div class="flex flex-col gap-1 min-w-0">
      <span class="text-xs font-mono">Connection &amp; relay indicators</span>
      <span class="text-xs font-mono text-muted-foreground leading-relaxed">
        Off hides the floating panel on the right that shows relay state and
        per-peer connection details during a call.
      </span>
    </div>
    <Switch
      aria-label="Connection and relay indicators"
      checked={displayPrefs.showConnectionInfo}
      onCheckedChange={(checked) => setShowConnectionInfo(checked)}
    />
  </div>
</div>
</div>
