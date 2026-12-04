<script lang="ts">
  import { useQc, useQs } from "$lib/runtime-config";

  let currentSection = $state("");

  // Both are optional pages an operator turns on, so everything about them on
  // this page - the nav entry, the section, the FAQ answers - is conditional.
  // An instance that does not serve them must not advertise them.
  const quickAny = useQs() || useQc();

  /**
   * The sections are numbered in sequence and 04 only exists when the optional
   * pages do, so everything after it shifts up by one when they are off.
   * Takes the number the section has WITH them, which is the order on screen.
   */
  const sectionNo = (withQuick: number) =>
    String(quickAny ? withQuick : withQuick - 1).padStart(2, "0");

  const navLinks = [
    { href: "#hero", label: "Awful.chat", accent: true },
    { href: "#features", label: "Features" },
    ...(useQs() || useQc() ? [{ href: "#quick", label: "No account" }] : []),
    { href: "#stack", label: "Stack" },
    { href: "#deploy", label: "Deploy" },
    { href: "#faq", label: "FAQ" },
    {
      href: "https://github.com/awful-org/awful.chat",
      label: "GitHub",
      external: true,
    },
  ];

  // Mirrored in index.html's FAQPage JSON-LD. An answer there may be shorter
  // than here, but must never contradict it: search engines cross-check the
  // structured data against the visible text.
  const faqs = [
    {
      q: "Do I need a phone number or an email?",
      a: "No. Your identity is a 12-word seed phrase generated on your device - it derives your keypair, and there is no account to create and nothing to hand over.",
    },
    {
      q: "Can the server read my messages?",
      a: "No. Chat messages, files and voice calls are end-to-end encrypted and travel peer-to-peer - the relay introduces peers, forwards encrypted traffic, and holds a 48-hour encrypted mailbox for offline DMs it cannot open (on by default, can be turned off in settings). Group video and screen share route through the SFU server, end-to-end encrypted: it can tell who is in a call and how much they send, but cannot see or hear them.",
    },
    {
      q: "How do I invite people to a room?",
      a: "Give them a short code. You choose how many people it lets in, up to 25, and how long it lasts, up to 30 minutes; they type it, open it as a link or scan its QR, and it stops working once they are in or the time runs out. Your app hands the room over, so it only works while you have the app open. Each room also has a permanent link, which never expires and lets in anyone who has it, including whoever it gets forwarded to: share that one only with people you would hand a key to.",
    },
    {
      q: "Can I host it myself?",
      a: "Yes. The whole stack is open source and ships as one Docker Compose file: the web app, a Go relay, a mediasoup SFU and a TURN server. Clone the repo, set a few env vars, run one docker compose command, and you have your own private chat instance that never talks to ours.",
    },
    {
      q: "How do voice and video calls work?",
      a: "Voice is always peer-to-peer over WebRTC. Group video and screen share go through a mediasoup SFU so many people can watch without melting anyone's upload bandwidth. They are end-to-end encrypted in your browser first, so the SFU cannot see them.",
    },
    {
      q: "Does it have plugins?",
      a: "Yes. Instances can ship plugins - watch-together listening parties, polls, a shared-Steam-library roulette - and a curated collection is maintained at awful-org/awfully-awesome. Operators pull them in with one deploy variable, and anyone can write their own. And /app opens any website - a game, a board - as a tile in a call.",
      link: {
        href: "https://github.com/awful-org/awfully-awesome",
        label: "Browse the curated plugins",
      },
    },
    {
      q: "What if I lose my seed phrase?",
      a: "It is gone, and so is the identity - there is no reset email because there is no account. Back up the 12 words; syncing a second device via QR code also works as a backup.",
    },
    ...(useQs()
      ? [
          {
            q: "Can I send someone a file without either of us having an account?",
            a: "Yes. Open /qs, drop the file in and send the short link it gives you. The file goes straight to whoever opens it over an encrypted peer-to-peer connection, so it is never uploaded to a server and nothing caps its size but your own machine. Everyone holding the link shares what they have already finished, so sending something large to a group does not mean uploading it once per person, and you can close the tab once somebody has it. There is also a one-time switch that closes the link the moment it has delivered, for when the link might outlive the handover.",
          },
        ]
      : []),
    ...(useQc()
      ? [
          {
            q: "Can I start a video call without signing up?",
            a: "Yes. Open /qc and send the link. Whoever opens it picks a name, or takes the one it remembers from last time, and joins: camera, screen share, text chat and the same apps that run in any other room here. Voice is peer-to-peer, video is end-to-end encrypted. Nothing about the call is kept - close the tab and the call, its chat and the throwaway identity it ran under are all gone, and it never appears in anybody's saved rooms. If you already have an identity on the device you can call as yourself instead, and the call is still disposable.",
          },
        ]
      : []),
    {
      q: "Is it really free and open source?",
      a: "Yes. Apache-2.0, source on GitHub, no premium tier, no data harvesting to pay for it.",
    },
  ];

  const marqueeItems = [
    { text: "NO ACCOUNTS", highlight: false },
    { text: "E2E ENCRYPTED", highlight: true },
    { text: "P2P MESH", highlight: false },
    { text: "SELF-HOSTED", highlight: true },
    { text: "OPEN SOURCE", highlight: false },
    { text: "WEBRTC", highlight: true },
    { text: "MEDIASOUP", highlight: false },
    { text: "PRIVATE BY DESIGN", highlight: true },
  ];

  const stats = [
    { value: "0", label: "EMAILS REQUIRED" },
    { value: "0", label: "PHONE NUMBERS" },
    { value: "0", label: "PERSONAL DATA" },
  ];

  const serverVisibility = [
    { canSee: true, label: "Room ID (not its key)" },
    { canSee: true, label: "Who is in a call*" },
    { canSee: true, label: "Connection details" },
    { canSee: false, label: "Message content" },
    { canSee: false, label: "Files & media" },
    { canSee: false, label: "Voice & video" },
  ];

  const stackItems = [
  {
    category: "ENCRYPTION",
    title: "Noise Protocol",
    subtitle: "+ Ed25519 + ML-KEM",
    description:
      "End-to-end encrypted connections with Noise protocol and an encrypted channel per room. Every message is signed with your identity key; direct messages and invites add post-quantum ML-KEM.",
    classes: "bento-item-lg",
  },
    {
      category: "IDENTITY",
      title: "BIP39",
      subtitle: "ed25519 keypair",
      description: "Same standard used by Bitcoin. Battle-tested cryptography.",
      classes: "bento-item-tall",
    },
    {
      category: "REALTIME",
      title: "WebRTC",
      subtitle: "",
      description: "Direct P2P connections. No middleman.",
      classes: "",
    },
    {
      category: "MEDIA",
      title: "Mediasoup",
      subtitle: "",
      description: "SFU for scalable video calls.",
      classes: "",
    },
    {
      category: "FILES",
      title: "WebTorrent",
      subtitle: "",
      description: "P2P file sharing. Any size.",
      classes: "",
    },
    {
      category: "STORAGE",
      title: "IndexedDB",
      subtitle: "",
      description:
        "Local-first architecture. Works offline. Syncs when you reconnect.",
      classes: "bento-item-lg",
    },
  ];

  const deployFeatures = [
    {
      tag: "100%",
      title: "Open Source",
      description: "Apache-2.0 licensed. Fork it. Audit it. Modify it.",
    },
    {
      tag: "DOCKER",
      title: "One Command Deploy",
      description: `Works on any server with Docker.
        (firewall rules also needs to be configured)`,
    },
    {
      tag: "FULL",
      title: "Data Sovereignty",
      description: "Your server. Your rules. You in control.",
    },
  ];

  // The phone nav: brand and a menu button in the pill, links in a panel
  // under it. Any navigation closes the panel.
  let menuOpen = $state(false);

  function handleNavClick(e: MouseEvent, href: string) {
    menuOpen = false;
    if (href.startsWith("#")) {
      e.preventDefault();
      document.querySelector(href)?.scrollIntoView({ behavior: "smooth" });
    }
  }

  const isActiveLink = $derived(
    (href: string) => href === "#" + currentSection
  );

  $effect(() => {
    const onScroll = () => {
      document.querySelectorAll<HTMLElement>("section[id]").forEach((s) => {
        if (window.scrollY >= s.offsetTop - 300) currentSection = s.id;
      });
    };
    window.addEventListener("scroll", onScroll);
    return () => window.removeEventListener("scroll", onScroll);
  });
</script>

<svelte:head>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link
    rel="preconnect"
    href="https://fonts.gstatic.com"
    crossorigin="anonymous"
  />
  <link
    href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap"
    rel="stylesheet"
  />
</svelte:head>

<div class="app scanlines noise">
  <!-- Floating Nav -->
  <nav class="nav" class:open={menuOpen}>
    {#each navLinks as link}
      {#if link.accent}
        <a
          href={link.href}
          class="accent-link nav-brand"
          class:active={isActiveLink(link.href)}
          onclick={(e) => handleNavClick(e, link.href)}>{link.label}</a
        >
      {/if}
    {/each}
    <button
      type="button"
      class="nav-toggle"
      aria-label={menuOpen ? "Close menu" : "Open menu"}
      aria-expanded={menuOpen}
      onclick={() => (menuOpen = !menuOpen)}
    >
      <span class="nav-toggle-bar"></span>
      <span class="nav-toggle-bar"></span>
      <span class="nav-toggle-bar"></span>
    </button>
    <div class="nav-links">
      {#each navLinks as link}
        {#if link.external}
          <a href={link.href} target="_blank" rel="noopener">{link.label}</a>
        {:else if !link.accent}
          <a
            href={link.href}
            class:active={isActiveLink(link.href)}
            onclick={(e) => handleNavClick(e, link.href)}>{link.label}</a
          >
        {/if}
      {/each}
    </div>
  </nav>

  <!-- Hero -->
  <section id="hero" class="hero-section">
    <div class="container">
      <div class="section-num">01 - INTRODUCTION</div>
      <h1 class="display-huge glitch">
        <span class="text-accent glow-text">Privacy</span><br />
        is
        <span class="underline-not"
          >not
          <svg
            class="strike"
            viewBox="0 0 537 59"
            preserveAspectRatio="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              stroke="#00ff88"
              stroke-linecap="round"
              stroke-width="3"
              d="M73.69 49.152c1.257.859 14.027-1.693 33.182-4.892 11.478-1.917 26.771-2.776 40.541-3.64 13.77-.866 25.617-1.29 68.106-4.47 42.49-3.179 115.264-9.102 169.254-13.635s86.992-7.494 104.628-9.23c18.936-1.866 21.905-2.597 23.623-2.809.026-.211-1.667-.634-3.173-.64s-2.776.416-4.084-1.712M55.741 46.587c2.04-.51 8.094-1.485 19.618-3.02m0 0c7.597-1.01 17.571-2.265 30.34-3.788 19.423-2.317 45.252-4.68 105.512-9.584 50.433-4.104 124.448-9.811 174.869-13.736M75.36 43.568l6.517-.532c30.827-2.526 72.656-6.09 116.622-9.904M75.359 43.568C1.834 49.54.646 48.718 1.04 47.882c.403-.859 2.519-1.705 85.479-11.45 82.96-9.743 246.701-28.36 255.951-28.853s-140.951 17.7-137.091 19.667c3.859 1.969 166.33-12.84 249.393-20.046S536.565.841 534.43 1.277c-2.134.436-5.096.436-8.148.436M386.08 16.459a33908 33908 0 0 0 33.982-2.661m-33.982 2.661 3.078-.284c59.108-5.459 65.874-6.516 30.904-2.377m-33.982 2.661c-5.671.523-11.786 1.082-18.278 1.673m52.26-4.334c19.759-1.564 28.98-2.338 33.007-2.697m-33.007 2.697-4.361.518m37.368-3.215c3.979-.354 2.885-.3 1.875-.202-.452.045-.884.098-1.875.202Zm0 0c-2.893.304-10.549 1.036-37.368 3.214m0 0c-7.826.636-17.283 1.395-28.729 2.303-5.91.468-12.35.976-19.17 1.514m47.899-3.817a7449 7449 0 0 0-27.896 3.373c-24.719 3.035-57.026 7.117-90.898 11.466m70.895-11.022c-65.472 5.161-165.995 13.056-169.303 15m169.303-15c-45.428 4.134-109.353 9.8-169.303 15m0 0q-.13.077-.058.14c.812.71 21.346.201 47.035-.697m0 0c11.131-.39 23.231-.852 35.112-1.32m-35.112 1.32a14501 14501 0 0 0-48.067 3.377c-64.715 4.66-63.446 5.084-5.269 2.026 17.741-.933 40.46-2.171 63.088-3.44m-9.752-1.963a11208 11208 0 0 1 51.431-3.42m-16.319 2.1c11.166-.44 22.14-.885 31.937-1.279m-31.937 1.279c-8.446 1.09-16.93 2.188-25.36 3.284m25.36-3.284c5.463-.705 10.911-1.406 16.319-2.1m15.618.821c6.629-.266 12.719-.51 17.966-.712m-17.966.712c-7.541.838-15.528 1.73-23.823 2.66m23.823-2.66a12943 12943 0 0 1 34.93-3.84m-16.964 3.128c9.051-.349 15.593-.577 18.062-.594 5.35-.039-9.066.94-32.033 2.326m13.971-1.732a5861 5861 0 0 0 29.693-3.76m-29.693 3.76a13191 13191 0 0 1-13.971 1.733m0 0c-8.327.502-17.777 1.058-27.818 1.638m27.818-1.638c-42.7 5.272-100.273 12.202-142.577 17.142m114.759-15.504c-10.704.619-22.077 1.265-33.474 1.904m33.474-1.904a54829 54829 0 0 0-134.113 15.223m100.639-13.32c-37.188 4.834-73.327 9.609-100.639 13.32m142.318-18.704c18.622-1.192 36.238-2.258 50.548-3.017m0 0c4.612-.245 8.881-.458 12.729-.633m-12.729.633c14.966-1.618 24.904-2.64 27.099-2.75 2.169-.109-3.464.699-14.37 2.117m0 0c15.647-.711 24.343-.796 20.909.153-9.891 2.73-123.218 14.222-207.15 22.482m0 0c-15.946 1.57-30.83 3.022-43.743 4.276q-13.391 1.3-23.789 2.297m67.532-6.573-9.029 1.051c-57.01 6.613-76.004 8.332-58.503 5.522m0 0c-55.867 5.356-47.112 4.128 23.103-3.97 7.691-.888 16.118-1.857 25.075-2.884m-48.178 6.854c6.15-.987 16.807-2.534 31.905-4.625 4.967-.687 10.417-1.434 16.273-2.23"
            />
          </svg>
        </span><br />
        optional.
      </h1>
      <div class="grid-2col hero-grid">
        <p class="hero-desc">
          Encrypted peer-to-peer chat with voice, video calls and file sharing
          - no account, no phone number.
          <span class="text-fg"
            >The server is a dumb pipe: it introduces peers, forwards
            ciphertext, and can't read any of it.</span
          >
          And you can host it yourself.
        </p>
        <div class="hero-buttons">
          <a href="/app" class="btn btn-primary">
            Start Chatting
            <svg
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              ><path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M17 8l4 4m0 0l-4 4m4-4H3"
              /></svg
            >
          </a>
          <a
            href="https://github.com/awful-org/awful.chat"
            class="btn btn-outline"
            target="_blank"
            rel="noopener"
          >
            <svg width="20" height="20" fill="currentColor" viewBox="0 0 24 24"
              ><path
                d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"
              /></svg
            >
            Source
          </a>
        </div>
      </div>
    </div>
    <div class="scroll-hint">Scroll</div>
  </section>

  <!-- Marquee -->
  <div class="marquee">
    <div class="marquee-content">
      {#each [...marqueeItems, ...marqueeItems] as item}
        <span class="marquee-item" class:highlight={item.highlight}
          >{item.text}</span
        >
      {/each}
    </div>
  </div>

  <!-- Identity Section -->
  <section id="features" class="section-center">
    <div class="grid-2col container">
      <div>
        <div class="section-num">02 - IDENTITY</div>
        <h2 class="display-large">
          12 words.<br />
          <span class="text-accent">That's you.</span>
        </h2>
        <p class="section-desc">
          No email. No phone number. No personal data. Your identity is derived
          from a BIP39 seed phrase that generates your ed25519 keypair. Memorize
          it. Burn it. Tattoo it. Your call.
        </p>
        <div class="stats-row">
          {#each stats as stat}
            <div>
              <div class="stat-value">{stat.value}</div>
              <div class="stat-label font-mono">{stat.label}</div>
            </div>
          {/each}
        </div>
      </div>
      <div class="terminal glow-box">
        <div class="terminal-header">
          <div class="terminal-dot" style="background: #ff5f57;"></div>
          <div class="terminal-dot" style="background: #febc2e;"></div>
          <div class="terminal-dot" style="background: #28c840;"></div>
          <span class="terminal-title">identity.gen</span>
        </div>
        <div class="terminal-body">
          <div class="terminal-line">
            <span class="terminal-prompt">$</span>
            <span class="terminal-cmd">awful generate-identity</span>
          </div>
          <div class="terminal-line">
            <span class="terminal-output">Generating BIP39 seed phrase...</span>
          </div>
          <div class="terminal-line" style="margin-top: 1rem;">
            <span class="terminal-output">Seed:</span>
          </div>
          <div class="seed-phrase">
            witch collapse practice feed shame<br />
            open despair creek road again<br />
            ice least
          </div>
          <div class="terminal-line" style="margin-top: 1rem;">
            <span class="terminal-output">Public key:</span>
          </div>
          <div class="pubkey">did:key:z6MkjSomRYwejbarg...f3kq</div>
          <div class="terminal-line" style="margin-top: 1rem;">
            <span class="text-accent">Ready.</span>
            <span class="terminal-output">Your identity exists only here.</span>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- Architecture Section -->
  <section class="section-center elevated">
    <div class="container">
      <div class="section-num">03 - ARCHITECTURE</div>
      <div class="grid-2col">
        <div>
          <h2 class="display-large">
            Peer to<br />
            <span class="text-accent">peer.</span>
          </h2>
          <p class="section-desc">
            Messages, files and voice calls travel directly between devices via
            WebRTC. The server only helps you find each other - it never sees
            your conversations. Built on mediasoup for video at scale
          </p>
          <p class="section-desc">
            *Camera and screen share go through a media server so more people
            can watch together. They are end-to-end encrypted with a key only
            the people in the room hold, so the server cannot see or hear them.
            It can still tell who is in a call, when, and how much data each
            person sends.
          </p>
        </div>
        <div class="visibility-list">
          {#each serverVisibility as item}
            <div class="visibility-item" class:cannot-see={!item.canSee}>
              <div>
                <div class="visibility-label font-mono">
                  {item.canSee ? "SERVER CAN SEE" : "SERVER CANNOT SEE"}
                </div>
                <div class="visibility-text" class:strikethrough={!item.canSee}>
                  {item.label}
                </div>
              </div>
              <div
                class="visibility-icon"
                class:check={item.canSee}
                class:cross={!item.canSee}
              >
                {#if item.canSee}
                  <svg
                    width="32"
                    height="32"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                    ><path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width="2"
                      d="M5 13l4 4L19 7"
                    /></svg
                  >
                {:else}
                  <svg
                    width="32"
                    height="32"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                    ><path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width="2"
                      d="M6 18L18 6M6 6l12 12"
                    /></svg
                  >
                {/if}
              </div>
            </div>
          {/each}
        </div>
      </div>
    </div>
  </section>

  <!-- Stack Section -->
  <!-- Optional pages, so the whole section is conditional. -->
  {#if quickAny}
    <section id="quick" class="section-center">
      <div class="container">
        <div class="section-num">04 - NO ACCOUNT</div>
        <h2 class="display-large section-title">
          Nothing to sign<br /><span class="text-accent">up for.</span>
        </h2>
        <p class="section-desc">
          Two pages that skip the app entirely. Open one, send the link, done.
          Neither asks for an account, an email or a name you do not feel like
          giving, and neither leaves anything behind on this device once the
          tab is closed.
        </p>
        <div class="grid-2col" style="margin-top: 3rem; text-align: left;">
          {#if useQs()}
            <div>
              <div class="bento-category font-mono">/qs</div>
              <div class="bento-title">Send a file</div>
              <p class="bento-desc text-muted">
                Drop a file in and send one short link. The bytes go straight
                to whoever opens it over an encrypted peer-to-peer connection:
                nothing is uploaded to a server, nothing is scanned, and there
                is no size limit anyone else decided. Everyone holding the link
                shares what they have finished, so a big file reaches a group
                without you uploading it once per person, and you can close the
                tab as soon as somebody has it. Or make it a one-time link that
                closes itself the moment it has delivered.
              </p>
              <a href="/qs" class="btn btn-outline" style="margin-top: 1.5rem;">
                Send a file &rarr;
              </a>
            </div>
          {/if}
          {#if useQc()}
            <div>
              <div class="bento-category font-mono">/qc</div>
              <div class="bento-title">Start a call</div>
              <p class="bento-desc text-muted">
                A link, a name if you want one, and you are in a call: camera,
                screen share, text chat and the same apps that run in any other
                room here. Voice goes peer-to-peer. Nothing about it is kept,
                so when the tab closes the call and its chat are gone, and it
                never appears in anybody's saved rooms. Already have an
                identity on this device? You can call as yourself instead, and
                the call stays just as disposable.
              </p>
              <a href="/qc" class="btn btn-outline" style="margin-top: 1.5rem;">
                Start a call &rarr;
              </a>
            </div>
          {/if}
        </div>
      </div>
    </section>
  {/if}

  <section id="stack" class="section-padded">
    <div class="container">
      <div class="section-num">{sectionNo(5)} - STACK</div>
      <h2 class="display-large section-title">
        Built for the<br /><span class="text-accent">privacy concerned.</span>
      </h2>
      <div class="bento">
        {#each stackItems as item}
          <div class="bento-item {item.classes}">
            <div>
              <div class="bento-category font-mono">{item.category}</div>
              <div class="bento-title">{item.title}</div>
              {#if item.subtitle}
                <div class="bento-subtitle text-muted">{item.subtitle}</div>
              {/if}
            </div>
            <p class="bento-desc text-muted">{item.description}</p>
          </div>
        {/each}
      </div>
    </div>
  </section>

  <!-- Self-host Section -->
  <section id="deploy" class="section-center">
    <div class="container">
      <div class="section-num">{sectionNo(6)} - DEPLOY</div>
      <div class="grid-2col">
        <div>
          <h2 class="display-large">
            Self-host<br />
            <span class="text-accent">everything.</span>
          </h2>
          <p class="section-desc">
            One compose file. Full control. Run your own private chat instance
            on any server. We don't even need to know you exist. That's the
            point.
          </p>
          <div class="terminal deploy-terminal">
            <div class="terminal-header">
              <div class="terminal-dot" style="background: #ff5f57;"></div>
              <div class="terminal-dot" style="background: #febc2e;"></div>
              <div class="terminal-dot" style="background: #28c840;"></div>
            </div>
            <div class="terminal-body">
              <div class="terminal-line">
                <span class="terminal-prompt">$</span>
                <span class="terminal-cmd"
                  >git clone git@github.com:awful-org/awful.chat.git</span
                >
              </div>
              <div class="terminal-line">
                <span class="terminal-prompt">$</span>
                <span class="terminal-cmd">cp .env.example .env</span>
              </div>
              <div class="terminal-line">
                <span class="terminal-prompt">$</span>
                <span class="terminal-cmd"
                  >docker compose -f docker-compose.dokploy.yml up -d</span
                >
              </div>
              <div class="terminal-line" style="margin-top: 1rem;">
                <span class="text-accent">Done.</span>
                <span class="terminal-output">Running at your domain.</span>
              </div>
            </div>
          </div>
        </div>
        <div class="feature-cards">
          {#each deployFeatures as feature}
            <div class="feature-card">
              <div class="feature-tag font-mono">{feature.tag}</div>
              <div class="feature-title">{feature.title}</div>
              <p class="feature-desc text-muted">{feature.description}</p>
            </div>
          {/each}
        </div>
      </div>
    </div>
  </section>

  <!-- FAQ Section -->
  <section id="faq" class="section-center">
    <div class="container">
      <div class="section-num">{sectionNo(7)} - FAQ</div>
      <h2 class="display-large section-title">
        Common<br /><span class="text-accent">questions.</span>
      </h2>
      <div class="faq-list">
        {#each faqs as faq}
          <div class="faq-item">
            <h3 class="faq-q">{faq.q}</h3>
            <p class="faq-a text-muted">
              {faq.a}
              {#if "link" in faq && faq.link}
                <a
                  href={faq.link.href}
                  target="_blank"
                  rel="noopener"
                  class="faq-link">{faq.link.label} &nearr;</a
                >
              {/if}
            </p>
          </div>
        {/each}
      </div>
    </div>
  </section>

  <!-- CTA Section -->
  <section class="cta-section">
    <div>
      <h2 class="display-huge text-accent glow-text glitch">
        Stop<br />being<br />watched.
      </h2>
      <div class="cta-buttons">
        <a href="/app" class="btn btn-primary btn-large flex justify-center">
          Launch Awful.chat
          <svg
            width="24"
            height="24"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            ><path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M17 8l4 4m0 0l-4 4m4-4H3"
            /></svg
          >
        </a>
      </div>
      <p class="cta-hint text-muted">
        No signup required. Just generate your seed phrase and go.
      </p>
    </div>
  </section>

  <!-- Footer -->
  <footer class="footer">
    <div class="footer-content container">
      <div class="footer-brand">
        <div class="footer-logo">
          Awful<span class="text-accent">.chat</span>
        </div>
        <div class="footer-tagline text-muted">
          Privacy is <u>not</u> optional.
        </div>
      </div>
      <div class="footer-links">
        <a
          href="https://github.com/awful-org/awful.chat"
          target="_blank"
          rel="noopener">GitHub</a
        >
        <a
          href="https://github.com/awful-org/awful.chat/tree/main/frontend/plugins#readme"
          target="_blank"
          rel="noopener">Write a plugin</a
        >
        <a
          href="https://github.com/awful-org/awfully-awesome"
          target="_blank"
          rel="noopener">Curated plugins</a
        >
        <a
          href="https://github.com/awful-org/awful-verify"
          target="_blank"
          rel="noopener">Verify this instance</a
        >
      </div>
      <div class="footer-license font-mono text-muted">
        100% OPEN SOURCE · APACHE-2.0 LICENSE
      </div>
    </div>
  </footer>
</div>

<style>
  /* CSS variables scoped to the root wrapper - no :root or :global needed */
  .app {
    --bg: #09090b;
    --bg-elevated: #121212;
    --fg: #e8e8e8;
    --fg-muted: #999;
    /* The landing's green. The app's --accent is the grey hover surface now,
       so this page names the primary green itself. */
    --accent: var(--primary);
    --accent-dim: oklch(0.7 0.15 155);
    --border: #1a1a1a;
    --glow: rgba(0, 255, 136, 0.15);

    min-height: 100vh;
    font-family: "Space Grotesk", system-ui, sans-serif;
    background: var(--bg);
    color: var(--fg);
    line-height: 1.5;
    overflow-x: hidden;
    /* Reset box model for everything inside */
    box-sizing: border-box;
  }

  .app *,
  .app *::before,
  .app *::after {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }

  .app ::selection {
    background: var(--accent);
    color: var(--bg);
  }

  /* Typography */
  .font-mono {
    font-family: monospace;
  }

  .display-huge {
    font-size: clamp(5rem, 15vw, 12rem);
    font-weight: 700;
    line-height: 0.9;
    letter-spacing: -0.04em;
  }

  .display-large {
    font-size: clamp(2.5rem, 8vw, 6rem);
    font-weight: 700;
    line-height: 1;
    letter-spacing: -0.03em;
  }

  .text-accent {
    color: var(--accent);
  }
  .text-muted {
    color: var(--fg-muted);
  }
  .text-fg {
    color: var(--fg);
  }

  @keyframes glitch {
    0%,
    100% {
      transform: translate(0);
    }
    25% {
      transform: translate(-1px, 1px);
    }
    50% {
      transform: translate(1px, -1px);
    }
    75% {
      transform: translate(-1px, -1px);
    }
  }

  .glitch:hover {
    animation: glitch 0.5s ease infinite;
  }

  /* Scanlines - fixed overlays scoped via the wrapper */
  .scanlines::before {
    content: "";
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: repeating-linear-gradient(
      0deg,
      rgba(0, 0, 0, 0.1) 0px,
      rgba(0, 0, 0, 0.1) 1px,
      transparent 1px,
      transparent 2px
    );
    pointer-events: none;
    z-index: 9999;
    opacity: 0.3;
  }

  .noise::after {
    content: "";
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noise'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noise)'/%3E%3C/svg%3E");
    opacity: 0.03;
    pointer-events: none;
    z-index: 9998;
  }

  .glow-text {
    text-shadow:
      0 0 60px var(--glow),
      0 0 120px var(--glow);
  }
  .glow-box {
    box-shadow:
      0 0 80px var(--glow),
      inset 0 0 40px rgba(0, 255, 136, 0.03);
  }

  /* Layout */
  .container {
    max-width: 1400px;
    margin: 0 auto;
    width: 100%;
  }

  section {
    min-height: 100vh;
    position: relative;
  }

  section:last-of-type {
    scroll-snap-align: none;
  }

  .section-num {
    font-family: "JetBrains Mono", monospace;
    font-size: 0.75rem;
    color: var(--fg-muted);
    letter-spacing: 0.2em;
    margin-bottom: 2rem;
  }

  .section-desc {
    font-size: 1.125rem;
    color: var(--fg-muted);
    margin-top: 2rem;
    line-height: 1.8;
    max-width: 500px;
  }

  .section-title {
    margin-bottom: 4rem;
  }
  .section-center {
    display: flex;
    align-items: center;
    padding: 0 2rem 3rem;
  }
  .section-padded {
    padding: 8rem 2rem;
  }
  .elevated {
    background: var(--bg-elevated);
  }

  /* Nav */
  .nav {
    position: fixed;
    top: 2rem;
    left: 50%;
    transform: translateX(-50%);
    z-index: 100;
    display: flex;
    align-items: center;
    gap: 2rem;
    padding: 1rem;
    background: rgba(5, 5, 5, 0.8);
    backdrop-filter: blur(20px);
    border: 1px solid var(--border);
    border-radius: 100px;
  }

  nav a {
    color: var(--fg-muted);
    text-decoration: none;
    font-size: 0.875rem;
    transition: color 0.2s;
  }

  nav a:hover {
    color: var(--fg);
  }
  nav a.active {
    color: var(--accent);
  }
  nav a.accent-link {
    color: var(--accent);
    font-weight: 600;
  }
  .nav-links {
    display: flex;
    align-items: center;
    gap: 2rem;
  }
  .nav-toggle {
    display: none;
  }

  /* Hero */
  .hero-section {
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 6rem 2rem 0 2rem;
  }

  .hero-grid {
    margin-top: 4rem;
    align-items: end;
  }

  .hero-desc {
    font-size: 1.25rem;
    color: var(--fg-muted);
    max-width: 500px;
    line-height: 1.7;
  }

  .hero-buttons {
    display: flex;
    gap: 1rem;
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .grid-2col {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4rem;
  }

  .scroll-hint {
    position: absolute;
    bottom: 3rem;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    color: var(--fg-muted);
    font-size: 0.75rem;
    letter-spacing: 0.2em;
    text-transform: uppercase;
  }

  .scroll-hint::after {
    content: "";
    width: 1px;
    height: 60px;
    background: linear-gradient(to bottom, var(--accent), transparent);
    animation: scroll-pulse 2s ease-in-out infinite;
  }

  @keyframes scroll-pulse {
    0%,
    100% {
      opacity: 0.3;
      transform: scaleY(1);
    }
    50% {
      opacity: 1;
      transform: scaleY(1.2);
    }
  }

  /* Marquee */
  .marquee {
    display: flex;
    overflow: hidden;
    white-space: nowrap;
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    padding: 2rem 0;
  }

  .marquee-content {
    display: flex;
    animation: marquee 30s linear infinite;
  }

  @keyframes marquee {
    from {
      transform: translateX(0);
    }
    to {
      transform: translateX(-50%);
    }
  }

  .marquee-item {
    padding: 0 3rem;
    font-size: clamp(1.5rem, 4vw, 3rem);
    font-weight: 600;
    color: var(--fg-muted);
    opacity: 0.3;
  }

  .marquee-item.highlight {
    color: var(--accent);
    opacity: 1;
  }

  /* Stats */
  .stats-row {
    display: flex;
    gap: 3rem;
    margin-top: 3rem;
  }
  .stat-value {
    font-size: 3rem;
    font-weight: 700;
    color: var(--accent);
  }
  .stat-label {
    font-size: 0.75rem;
    color: var(--fg-muted);
  }

  /* Terminal */
  .terminal {
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
    font-family: "JetBrains Mono", monospace;
    font-size: 0.875rem;
  }

  .terminal-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    background: rgba(255, 255, 255, 0.02);
  }

  .terminal-dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
  }
  .terminal-title {
    margin-left: auto;
    color: var(--fg-muted);
    font-size: 0.75rem;
  }
  .terminal-body {
    padding: 20px;
  }
  .terminal-line {
    display: flex;
    gap: 12px;
    margin-bottom: 8px;
  }
  .terminal-prompt {
    color: var(--accent);
  }
  .terminal-cmd {
    color: var(--fg);
  }
  .terminal-output {
    color: var(--fg-muted);
  }

  .seed-phrase {
    color: var(--accent);
    padding: 1rem;
    background: rgba(0, 255, 136, 0.05);
    border: 1px solid var(--border);
    margin: 0.5rem 0;
  }

  .pubkey {
    color: var(--fg);
    word-break: break-all;
  }
  .deploy-terminal {
    margin-top: 3rem;
  }

  /* Visibility list */
  .visibility-list {
    display: flex;
    flex-direction: column;
    gap: 1px;
    background: var(--border);
  }

  .visibility-item {
    background: var(--bg);
    padding: 2rem;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .visibility-item.cannot-see {
    opacity: 0.4;
  }
  .visibility-label {
    font-size: 0.75rem;
    color: var(--fg-muted);
    margin-bottom: 0.5rem;
  }
  .visibility-text {
    font-size: 1.25rem;
  }
  .visibility-text.strikethrough {
    text-decoration: line-through;
  }
  .visibility-icon {
    font-size: 2rem;
  }
  .visibility-icon.check {
    color: var(--accent);
  }
  .visibility-icon.cross {
    color: #ff4444;
  }

  /* Bento */
  .bento {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 1px;
    background: var(--border);
  }

  .bento-item {
    background: var(--bg-elevated);
    padding: 2rem;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-height: 200px;
    position: relative;
    overflow: hidden;
    transition: background 0.3s;
  }

  .bento-item-lg {
    grid-column: span 2;
  }
  .bento-item-tall {
    grid-row: span 2;
  }
  .bento-category {
    font-size: 0.875rem;
    color: var(--accent);
    margin-bottom: 1rem;
  }
  .bento-title {
    font-size: 2rem;
    font-weight: 600;
  }
  .bento-subtitle {
    margin-top: 0.5rem;
  }
  .bento-desc {
    font-size: 0.875rem;
  }

  /* Feature cards */
  .feature-cards {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  .feature-card {
    position: relative;
    padding: 3rem;
    border: 1px solid var(--border);
    background: var(--bg);
    transition: all 0.3s;
  }

  .feature-card:hover {
    border-color: var(--accent);
    transform: translateY(-4px);
  }

  .feature-card::before {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    width: 4px;
    height: 100%;
    background: var(--accent);
    transform: scaleY(0);
    transition: transform 0.3s;
  }

  .feature-card:hover::before {
    transform: scaleY(1);
  }
  .feature-tag {
    font-size: 0.75rem;
    color: var(--accent);
    margin-bottom: 1rem;
  }
  .feature-title {
    font-size: 1.5rem;
    font-weight: 600;
  }
  .feature-desc {
    margin-top: 0.75rem;
    font-size: 0.875rem;
  }

  /* Buttons */
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 0.75rem;
    padding: 1rem 2rem;
    font-family: inherit;
    font-size: 1rem;
    font-weight: 600;
    text-decoration: none;
    border: none;
    cursor: pointer;
    transition: all 0.2s;
  }

  .btn-primary {
    background: var(--accent);
    color: var(--bg);
  }
  .btn-primary:hover {
    background: var(--accent-dim);
    transform: translateY(-2px);
    box-shadow: 0 10px 40px var(--glow);
  }
  .btn-outline {
    background: transparent;
    color: var(--fg);
    border: 1px solid var(--border);
  }
  .btn-outline:hover {
    border-color: var(--accent);
    color: var(--accent);
  }
  .btn-large {
    font-size: 2rem;
    padding: 1.25rem 3rem;
  }

  /* FAQ */
  .faq-list {
    max-width: 46rem;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 2.5rem;
    text-align: left;
  }

  .faq-q {
    font-size: 1.15rem;
    font-weight: 600;
    margin-bottom: 0.5rem;
  }

  .faq-a {
    line-height: 1.65;
  }

  .faq-link {
    color: var(--accent);
    text-decoration: none;
  }

  .faq-link:hover {
    text-decoration: underline;
  }

  /* CTA */
  .cta-section {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 2rem;
    text-align: center;
  }
  .cta-buttons {
    display: flex;
    gap: 1rem;
    justify-content: center;
    margin-top: 3rem;
  }
  .cta-hint {
    margin-top: 2rem;
    font-size: 1rem;
  }

  /* Footer */
  .footer {
    border-top: 1px solid var(--border);
    padding: 4rem 2rem;
    min-height: 200px;
    display: flex;
    align-items: center;
  }

  .footer-content {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 2rem;
    width: 100%;
  }

  .footer-logo {
    font-size: 1.5rem;
    font-weight: 600;
    margin-bottom: 0.5rem;
  }
  .footer-tagline {
    font-size: 0.875rem;
  }
  .footer-links {
    display: flex;
    gap: 3rem;
  }

  .footer-links a {
    color: var(--fg-muted);
    text-decoration: none;
    font-size: 0.875rem;
    transition: color 0.2s;
  }

  .footer-links a:hover {
    color: var(--accent);
  }
  .footer-license {
    font-size: 0.75rem;
  }

  .underline-not {
    position: relative;
    display: inline-block;
    font-weight: 900;
  }

  .strike {
    position: absolute;
    bottom: -10px;
    left: -14%;
    width: 140%;
    height: 38px;
    pointer-events: none;
    filter: drop-shadow(0 0 3px #00ff8840) drop-shadow(0 0 8px #00ff8850);
  }

  /* Mobile optimization: fix horizontal overflow and improve readability */
  @media (max-width: 480px) {
    .display-huge {
      font-size: clamp(2rem, 11vw, 4rem);
    }
    .hero-section {
      padding: 4rem 1rem 0 1rem;
    }
    /* A 120px glow around a three-line headline covers most of a phone
       screen and the caption under it; a tighter glow reads the same. */
    .glow-text {
      text-shadow: 0 0 30px var(--glow);
    }
    .cta-section {
      padding: 0 1.5rem;
    }
  }

  /* Responsive */

  @media (max-width: 900px) {
    .grid-2col {
      grid-template-columns: 1fr;
      gap: 3rem;
    }
  }

  @media (max-width: 768px) {
    /* Six links never fit one pill on a phone: they clipped at both ends,
       then wrapped into ragged rows. The pill holds the brand and a menu
       button; the links open in a panel under it, one 44px row each. */
    .nav {
      top: 1rem;
      width: calc(100% - 2rem);
      padding: 0.375rem 0.5rem 0.375rem 1rem;
      gap: 0.5rem;
      justify-content: space-between;
      flex-wrap: wrap;
      border-radius: 1.5rem;
    }
    nav a {
      font-size: 0.9rem;
    }
    .nav-toggle {
      display: inline-flex;
      flex-direction: column;
      justify-content: center;
      gap: 5px;
      width: 44px;
      height: 44px;
      padding: 0 12px;
      border: 0;
      background: transparent;
      cursor: pointer;
    }
    .nav-toggle-bar {
      display: block;
      width: 100%;
      height: 2px;
      border-radius: 2px;
      background: var(--fg);
      transition:
        transform 0.2s,
        opacity 0.2s;
    }
    .nav.open .nav-toggle-bar:nth-child(1) {
      transform: translateY(7px) rotate(45deg);
    }
    .nav.open .nav-toggle-bar:nth-child(2) {
      opacity: 0;
    }
    .nav.open .nav-toggle-bar:nth-child(3) {
      transform: translateY(-7px) rotate(-45deg);
    }
    .nav-links {
      display: none;
      width: 100%;
      flex-direction: column;
      gap: 0;
      margin-top: 0.25rem;
      padding: 0.25rem 0 0.25rem;
      border-top: 1px solid var(--border);
    }
    .nav.open .nav-links {
      display: flex;
    }
    .nav-links a {
      display: flex;
      align-items: center;
      min-height: 44px;
      padding: 0 0.5rem;
    }
    /* Footer links wrapped word by word ("Write / a / plugin") because each
       one was allowed to break inside; wrap between links instead. */
    .footer-links {
      flex-wrap: wrap;
      justify-content: center;
      gap: 0.5rem 1.5rem;
    }
    .footer-links a {
      white-space: nowrap;
      padding: 0.5rem 0;
    }
    .display-huge {
      font-size: clamp(2.5rem, 12vw, 5rem);
    }
    .display-large {
      font-size: clamp(2rem, 8vw, 3.5rem);
    }
    .bento {
      grid-template-columns: repeat(2, 1fr);
      background: var(--bg);
    }
    .bento-item-lg {
      grid-column: span 2;
    }
    .bento-item-tall {
      grid-row: span 1;
    }
    .bento-item {
      min-height: 140px;
      padding: 1.25rem;
    }
    .bento-title {
      font-size: 1.25rem;
    }
    section {
      padding: 8rem 1.25rem;
      min-height: auto;
      margin-bottom: 10rem;
    }
    .hero-section {
      padding-top: 8rem;
    }
    .terminal {
      font-size: 0.75rem;
      overflow-x: auto;
    }
    .terminal-body {
      padding: 1rem;
      overflow-x: auto;
    }
    .terminal-cmd {
      word-break: break-all;
      overflow-wrap: break-word;
    }
    .marquee-item {
      padding: 0 1.5rem;
      font-size: 1.25rem;
    }
    .marquee {
      margin-bottom: 6rem;
    }
    .scroll-hint {
      display: none;
    }
    .feature-card {
      padding: 1.5rem;
    }
    .feature-cards {
      margin-top: 4rem;
    }
    .cta-section {
      margin-top: 8rem;
      margin-bottom: 8rem;
    }
    .section-center.elevated {
      margin-bottom: 0;
      min-height: 100vh;
      padding-top: 6rem;
      padding-bottom: 6rem;
    }
    .btn {
      padding: 0.875rem 1.5rem;
      font-size: 0.875rem;
    }
    .hero-buttons {
      flex-direction: column;
      margin-top: 3rem;
      margin-bottom: 6rem;
    }
    .hero-buttons .btn {
      width: 100%;
      justify-content: center;
    }
    .cta-section .btn {
      width: 100%;
      font-size: 1rem;
      padding: 1rem 2rem;
    }
    .footer-content {
      flex-direction: column;
      text-align: center;
    }
    .footer-license {
      order: -1;
    }
    .stats-row {
      gap: 1.5rem;
    }
    .stat-value {
      font-size: 2rem;
    }
    .strike {
      position: absolute;
      bottom: -6px;
      left: -14%;
      width: 138%;
      height: 18px;
      pointer-events: none;
    }
  }
</style>
