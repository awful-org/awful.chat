<script lang="ts">
  import {
    HardDrive,
    KeyRound,
    Send,
    RefreshCw,
    Hash,
    FileDown,
    Server,
    Smartphone,
    Bell,
    Wifi,
    Video,
    Globe,
  } from "@lucide/svelte";
  // compact: the four that matter first, short, with the rest one click away.
  // brief: only those four, short and unboxed, for the first screen's card;
  // from/to pick some of them.
  let {
    compact = false,
    brief = false,
    from = 0,
    to = 4,
  }: { compact?: boolean; brief?: boolean; from?: number; to?: number } = $props();
  let expanded = $state(false);
  const essentials = [
    "Use an instance you trust: its operator supplies the app code and a modified app can read your messages and recovery phrase.",
    "Camera and screen sharing are relayed by a media server, end-to-end encrypted: its operator cannot see or hear them. Voice uses peer-to-peer connections, with TURN fallback when needed.",
    "Your history lives on your devices and peers. Back it up before clearing site data. Offline DMs wait encrypted at the relay for up to 48 hours.",
    "Write down your 12 recovery words outside this device. There is no password reset. The words restore your identity, not a guaranteed copy of your history.",
  ];

  // Single source of truth for the "how this app behaves" copy. Rendered on the
  // first screen (IdentitySetup, brief), in its "How this app works" dialog and
  // in the Quirks settings tab.
  const quirks = [
    // The WARNINGS lead: these are the trust decisions in the list.
    {
      icon: Server,
      warn: true,
      title: "Only use an instance you trust",
      body: "The instance hands your browser the app itself, on every visit. A malicious operator can serve modified code - to everyone or just to you - and nothing in a browser can detect that: the source being open lets you verify what is published, never what you were served. End-to-end encryption is only as honest as the code doing the encrypting, so use an instance run by you or by someone you actually trust. Self-hosting is the strong answer.",
    },
    {
      icon: Video,
      title: "Voice is peer-to-peer, video is relayed encrypted",
      body: "Your messages, files and voice audio travel between peers, end-to-end encrypted. When two people cannot connect directly, a relay carries the encrypted traffic and cannot read it. Camera and screen share are relayed by a media server so bigger calls work. They are encrypted on your device with a key only the people in the room hold, so the server and whoever runs it cannot see or hear them. It can still tell who is in a call, when, and how much data each person sends.",
    },
    {
      icon: HardDrive,
      title: "Every device is a server, yours included",
      body: "Messages, files and your identity live in this browser's storage, not on a server (the one exception: offline DMs wait encrypted at the relay for up to 48 hours). Clearing site data, private browsing or uninstalling the app erases your copy. That is not always fatal: everyone in a room keeps their own copy, so with your 12 words you can restore your identity, rejoin with the room's invite link and pull history back from peers who are online and still have it. Expect gaps in what comes back, and if everyone in a room wipes their data the conversation is gone for good. Settings > Data can ask the browser to protect this storage from being cleared automatically when space runs low.",
    },
    {
      icon: KeyRound,
      title: "12 words are your account",
      body: "No email, no phone number, no password reset. Your recovery phrase is shown once during setup: store it somewhere outside this device. Lose both the phrase and the device and the account is gone for good. Your password only decrypts that phrase locally, and biometric unlock stays tied to the device you enabled it on.",
    },
    {
      icon: Globe,
      title: "People you connect to see your IP address",
      body: "Messages, voice and files go directly between devices, so everyone you connect with learns your IP address, as in any peer-to-peer app. So do the relay that introduces you and the media server during calls. Link previews and images from other sites are loaded by your device, and those sites see your address too: Settings > App > External previews and media turns that off. If your address matters, use a VPN.",
    },
    {
      icon: Send,
      title: "DMs are the only messages that wait for you",
      body: "A direct message travels straight between your devices when you are both online. If the other person has the app closed, an encrypted copy waits for them at the relay for up to 48 hours - the offline inbox - and they collect it the next time they open the app. The relay never sees the content, and the message carries no sender, but whoever runs it sees the address it came from and could match that to who was online. You can turn the inbox off in Settings > Session/Sync, and then DMs behave like room messages: they only move while you are both there. Delivery and read receipts exist in DMs only, not in rooms. A DM from someone who is not a contact and shares no room with you arrives as a request: it does not notify you, sends them no delivered or read ticks, and waits under Requests until you accept it.",
    },
    {
      icon: RefreshCw,
      title: "A room message needs the other person to have the app open",
      body: "Room messages are not stored anywhere for later. They go straight to the people whose app is open at the same moment as yours, and nobody else receives them right then - there is no offline inbox for rooms, only for DMs. Someone who was away gets your message when they come back and pull history from a peer who was there and kept it, so it arrives only if such a peer is online. Anything nobody kept is gone.",
    },
    {
      icon: Hash,
      title: "A short code invites; the permanent link is the key",
      body: "A short code lets in the number of people you choose, for up to 30 minutes, and only while your app is open: it is the careful way to invite someone. The room's permanent link never expires - anyone holding it can join, now or later, including anyone it is forwarded to, and a browser it was opened in remembers it, so paste it into the join field instead. Either way, whoever gets in holds the room like any member and can invite others too. There are no roles, bans or moderation tools yet.",
    },
    {
      icon: FileDown,
      title: "Files come from other people, not a CDN",
      body: "Attachments move over WebTorrent, directly between people, so a download only progresses while somebody who has that file is online. Downloading also makes you a source: you share it onward, so the more people who keep a copy the faster and more available it gets. Files you send or download are kept on this device and shared again automatically after a restart; where the browser gives the app no file storage, only while it stays open. When the last copy is gone, the file is gone.",
    },
    {
      icon: Smartphone,
      title: "Extra devices need an explicit pairing",
      body: "Signing in elsewhere does not pull your history. Pair devices from Settings > Session/Sync with a QR code, which expires after 5 minutes. Pairing copies what exists at that moment, it is not a continuous cloud sync, and it is best to use one device at a time.",
    },
    {
      icon: Bell,
      title: "A notification can wake this device, and it says nothing",
      body: "With the app closed, the relay can wake this device when a DM is waiting for you. That push carries no content, only that there is mail; the app then collects it and decrypts it here. It is on by default and can be turned off in Settings > App. Room messages never trigger it: they wait with your peers, not at the relay. Brave ships with its push service switched off, and Settings says so when that is why nothing arrives.",
    },
    {
      icon: Wifi,
      title: "Your browser may ask about your local network",
      body: "When another member is on the same Wi-Fi as you, the direct connection between you runs over the local network, and Chrome-based browsers ask before allowing a website to do that. Allowing it keeps calls and file transfers on the fastest path. Denying it still works, through the relay or a TURN server, only slower.",
    },
  ];
</script>

{#if brief}
  <ul class="flex flex-col gap-3">
    {#each quirks.slice(from, Math.min(to, essentials.length)) as quirk, i (quirk.title)}
      <li class="flex gap-2.5">
        <quirk.icon
          class="size-3.5 mt-px shrink-0 {quirk.warn ? 'text-amber-500' : 'text-primary'}"
        />
        <!-- The short lines stand on their own: the titles would only repeat them. -->
        <p class="text-xs font-mono leading-relaxed {quirk.warn ? 'text-foreground' : 'text-muted-foreground'}">
          {essentials[from + i]}
        </p>
      </li>
    {/each}
  </ul>
{:else}
<div class="flex flex-col gap-2">
  {#each compact && !expanded ? quirks.slice(0, 4) : quirks as quirk, i (quirk.title)}
    <div
      class="flex gap-3 p-3 rounded-lg border {quirk.warn
        ? 'bg-amber-500/5 border-amber-500/40'
        : 'bg-muted/30 border-border/50'}"
    >
      <quirk.icon
        class="w-4 h-4 mt-0.5 shrink-0 {quirk.warn
          ? 'text-amber-500'
          : 'text-primary'}"
      />
      <div class="flex flex-col gap-1 min-w-0">
        <p class="text-xs font-mono font-semibold text-foreground">
          {quirk.title}
        </p>
        <p class="text-xs font-mono text-muted-foreground leading-relaxed">
          {compact && !expanded ? essentials[i] : quirk.body}
        </p>
      </div>
    </div>
  {/each}
  {#if compact}
    <button type="button" aria-expanded={expanded} onclick={() => expanded = !expanded} class="rounded-md px-3 py-2 text-left text-sm text-primary hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
      {expanded ? "Show the essentials" : "More about delivery, invites, files and devices"}
    </button>
  {/if}
</div>
{/if}
