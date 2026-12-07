<script lang="ts">
  import "./landing/fonts.css";
  import { onMount } from "svelte";
  import { useQc, useQs } from "$lib/runtime-config";
  import { createFresco, type Fresco, type FrescoArt } from "./landing/fresco";
  import { animate, ease, enterApp, forgetFlash } from "./landing/handoff";
  import { releasePrerendered } from "./landing/prerendered";
  import PrivacyDemo from "./landing/PrivacyDemo.svelte";
  import appShot from "./landing/assets/app.png";
  import appShotPhone from "./landing/assets/app-phone.png";

  // Chapel meets terminal. One dark world, by choice. A classical serif for
  // what is said, a monospace for what is proven, the fresco in characters as
  // the only picture. Green is kept for the one action and the one word.

  // Both are optional pages an operator turns on, so everything about them on
  // this page - the nav entry and the section - is conditional. An instance
  // that does not serve them must not advertise them.
  const quickAny = useQs() || useQc();

  /**
   * The sections are numbered in sequence and 03 only exists when the optional
   * pages do, so everything after it shifts up by one when they are off.
   * Takes the number the section has WITH them, which is the order on screen.
   */
  const sectionNo = (withQuick: number) =>
    String(quickAny ? withQuick : withQuick - 1).padStart(2, "0");

  const GITHUB = "https://github.com/awful-org/awful.chat";

  // Mirrored in index.html's FAQPage JSON-LD. An answer there may be shorter
  // than here, but must never contradict it: search engines cross-check the
  // structured data against the visible text.
  const faqs: { q: string; a: string; link?: { href: string; label: string } }[] = [
    {
      q: "Do I need a phone number or an email?",
      a: "No. Your identity is a 12-word seed phrase generated on your device - it derives your keypair, and there is no account to create and nothing to hand over.",
    },
    {
      q: "Can the server read my messages?",
      a: "No. Chat messages, files and voice calls are end-to-end encrypted and travel peer-to-peer - the relay introduces peers, forwards encrypted traffic, and holds a 48-hour encrypted mailbox for offline DMs it cannot open (on by default, can be turned off in settings). Group video and screen share route through the SFU server, end-to-end encrypted: it can tell who is in a call and how much they send, but cannot see or hear them.",
    },
    {
      q: "Can the people I talk to see my IP address?",
      a: "Yes. A direct connection means the devices you talk to learn your IP address, as in any peer-to-peer app, and so does the server that introduces you. If that matters to you, use a VPN.",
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
    {
      q: "Is it really free and open source?",
      a: "Yes. Apache-2.0, source on GitHub, no premium tier, no data harvesting to pay for it.",
    },
  ];

  const words = [
    "witch",
    "collapse",
    "practice",
    "feed",
    "shame",
    "open",
    "despair",
    "creek",
    "road",
    "again",
    "ice",
    "least",
  ];

  const reduced =
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  let artBox: HTMLDivElement;
  let cv: HTMLCanvasElement;
  let ov: HTMLCanvasElement;
  let startBtn: HTMLAnchorElement;
  let flash: HTMLDivElement;
  let fresco: Fresco | null = null;
  let busy = false;

  // In-page links scroll; they do not put a fragment in the address, which
  // main.ts reads for room links.
  function toSection(e: MouseEvent, href: string) {
    e.preventDefault();
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.querySelector(href)?.scrollIntoView({ behavior: calm ? "auto" : "smooth" });
  }

  /**
   * Into the app. From the hero the fingers touch first and the flash grows
   * from where they meet; from the last button it grows from the button. A
   * modified click (new tab, new window) is the browser's, as on any link.
   */
  async function go(e: MouseEvent, fromHero: boolean) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (busy) return;
    busy = true;
    if (reduced) {
      // No touch and no burst of light: the page fades to white, which is
      // not movement, and the app fades in from it as it does otherwise.
      flash.classList.add("full");
      await animate(260, (t) => (flash.style.opacity = String(t)));
      enterApp(true);
      return;
    }
    const origin = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const f = fromHero ? fresco : null;
    let fx = origin.left + origin.width / 2,
      fy = origin.top + origin.height / 2;
    if (f) ({ x: fx, y: fy } = await f.touch());
    // The glow starts at the touch, flickers, then takes the screen.
    flash.style.setProperty("--fx", fx + "px");
    flash.style.setProperty("--fy", fy + "px");
    flash.style.opacity = "1";
    const flick = (t: number) => 0.94 + 0.06 * Math.sin(t * Math.PI * 3); // a breath, not a strobe
    await animate(380, (t) => {
      f?.setGlow((0.15 + 0.5 * t) * flick(t));
      flash.style.setProperty("--fr", (4 + 26 * t) * flick(t) + "px");
    });
    const reach = Math.hypot(Math.max(fx, innerWidth - fx), Math.max(fy, innerHeight - fy));
    await animate(420, (t) => {
      const q = t * t * t;
      f?.setGlow(0.65 + 0.35 * t);
      flash.style.setProperty("--fr", 30 + q * reach + "px");
    });
    flash.classList.add("full");
    // Under the white, the app takes the landing page's place. It loads as a
    // page of its own and fades the white out once it is up (handoff.ts).
    enterApp(true);
  }

  /** Back to how the page loaded: for a return to it from the browser's cache. */
  function reset() {
    flash.classList.remove("full");
    flash.style.opacity = "0";
    flash.style.setProperty("--fr", "0px");
    fresco?.reset();
    busy = false;
  }

  onMount(() => {
    // In the document now: take the place of the pre-rendered copy, if the
    // server sent one (landing/prerendered.ts).
    releasePrerendered();
    forgetFlash();
    let gone = false;
    // The picture is a chunk of its own: nobody who goes straight to a room
    // downloads it.
    import("./landing/assets/art.json").then(
      (m) => {
        if (gone) return;
        fresco = createFresco({
          box: artBox,
          cv,
          ov,
          btn: startBtn,
          art: m.default as unknown as FrescoArt,
          reduced,
        });
      },
      (error) => console.error("[landing] the fresco could not load", error)
    );
    // Back from the app to a page the browser kept as it was left: white.
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) reset();
    };
    addEventListener("pageshow", onShow);
    return () => {
      gone = true;
      fresco?.destroy();
      fresco = null;
      removeEventListener("pageshow", onShow);
    };
  });
</script>

<div class="landing">
  <nav class="nav" aria-label="Sections">
    <a class="brand" href="#hero" onclick={(e) => toSection(e, "#hero")}>Awful.chat</a>
    <a href="#the-app" onclick={(e) => toSection(e, "#the-app")}>The app</a>
    {#if quickAny}
      <a href="#quick" onclick={(e) => toSection(e, "#quick")}>No account</a>
    {/if}
    <a href="#peers" onclick={(e) => toSection(e, "#peers")}>Privacy</a>
    <a href="#selfhost" onclick={(e) => toSection(e, "#selfhost")}>Self-host</a>
    <a href="#faq" onclick={(e) => toSection(e, "#faq")}>FAQ</a>
    <a class="keep" href={GITHUB} target="_blank" rel="noopener">GitHub</a>
  </nav>

  <section class="hero" id="hero">
    <div class="copy">
      <div class="section-num">01 Introduction</div>
      <h1>Privacy is <span class="not">not</span> optional.</h1>
    </div>
    <div class="art" bind:this={artBox}>
      <canvas bind:this={cv} aria-hidden="true"></canvas>
      <canvas bind:this={ov} aria-hidden="true"></canvas>
      <div class="cta">
        <a class="btn" href="/app" bind:this={startBtn} onclick={(e) => go(e, true)}
          >Start Chatting
          <svg
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            viewBox="0 0 24 24"
            aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg
          >
        </a>
      </div>
    </div>
    <p class="desc">
      Encrypted peer-to-peer chat with voice, video calls and file sharing. No account, no
      phone number. <strong
        >The server is a dumb pipe: it introduces peers, forwards ciphertext, and can't read
        any of it.</strong
      > And you can host it yourself.
    </p>
  </section>

  <p class="claims">
    <span>No accounts</span><span>End-to-end encrypted</span><span>Peer to peer</span><span
      >Nothing to install</span
    ><span>Free and open source</span>
  </p>

  <section id="the-app" class="sec elevated">
    <div class="container">
      <div class="section-num">02 The app</div>
      <h2 class="display-large section-title">Rooms, calls and files<br />for your group.</h2>
      <div class="app-grid">
        <div>
          <ul class="gets">
            <li><b>Rooms</b> with text and voice channels, and direct messages.</li>
            <li>
              <b>Voice calls</b> with noise suppression, plus camera at 30 fps and screen share at up to 60 fps.
            </li>
            <li><b>Files</b> of any size, sent from device to device.</li>
            <li><b>Plugins</b>: polls, watch-together, or any website as a tile in a call.</li>
            <li>
              <b>Nothing to install.</b> It runs in your browser, and you can add it to your home
              screen. Free.
            </li>
          </ul>
        </div>
        <picture class="shot-wrap"
          ><source
            media="(max-width: 899px)"
            srcset={appShotPhone}
            width="780"
            height="1600"
          /><img
            class="shot"
            src={appShot}
            width="2400"
            height="1520"
            loading="lazy"
            alt="Awful.chat with a room open: a text channel and a voice channel on the left, two people in a call, and their conversation below."
          /></picture
        >
      </div>
    </div>
  </section>

  <!-- Optional pages, so the whole section is conditional. -->
  {#if quickAny}
    <section id="quick" class="sec">
      <div class="container">
        <div class="section-num">03 No account</div>
        <h2 class="display-large section-title">Nothing to sign<br />up for.</h2>
        <p class="section-desc wide">
          Two pages that skip the app entirely. Open one, send the link, done. Neither asks for
          an account, an email or a name you do not feel like giving.
        </p>
        <div class="grid-2col top quick">
          {#if useQs()}
            <div>
              <div class="path">/qs</div>
              <h3 class="item-title">Send a file</h3>
              <p class="item-desc">
                Drop a file in and send one short link. The bytes go straight to whoever opens
                it, encrypted, with no upload to a server and no size limit. Make it a one-time
                link and it closes itself once it has delivered.
              </p>
              <a href="/qs" class="btn btn-outline">Send a file &rarr;</a>
            </div>
          {/if}
          {#if useQc()}
            <div>
              <div class="path">/qc</div>
              <h3 class="item-title">Start a call</h3>
              <p class="item-desc">
                A link, a name if you want one, and you are in a call with camera, screen share
                and chat. Nothing about it is kept: when the tab closes, the call and its chat are
                gone.
              </p>
              <a href="/qc" class="btn btn-outline">Start a call &rarr;</a>
            </div>
          {/if}
        </div>
      </div>
    </section>
  {/if}

  <section id="identity" class="sec elevated">
    <div class="grid-2col container">
      <div>
        <div class="section-num">{sectionNo(4)} Identity</div>
        <h2 class="display-large">12 words.<br /><span class="acc">That's you.</span></h2>
        <p class="section-desc">
          No email. No phone number. No personal data. Your account is 12 words made on your
          device, and they never leave it. Write them down: they are the only way back in, and
          nobody can reset them for you. Memorize it. Burn it. Tattoo it. Your call.
        </p>
        <p class="zero"><b>0</b><span>emails, phone numbers<br />or personal data required</span></p>
      </div>
      <div class="phrase">
        <p class="view-label">Your recovery phrase</p>
        <ol class="words">
          {#each words as word (word)}<li>{word}</li>{/each}
        </ol>
        <p class="phrase-note">An example. Yours is made when you start, on your device.</p>
      </div>
    </div>
  </section>

  <section class="sec" id="peers">
    <div class="container">
      <div class="section-num">{sectionNo(5)} Peer to peer</div>
      <div class="grid-2col">
        <div>
          <h2 class="display-large">The server can't read a word.<br />Or see a frame.</h2>
          <p class="section-desc">
            Messages, files and voice calls go straight from your device to the people you're
            talking to. Our server introduces you, then gets out of the way.
          </p>
          <p class="section-desc small">
            Sometimes it has to carry something: two devices that can't reach each other
            directly, a message for someone who is offline, a group video call. That is locked on
            your device first, so all the server ever holds is noise it can't open. What it can
            tell: that a room exists, who is in a call and when, and the connection details any
            server sees.
          </p>
        </div>
        <div class="demo">
          <PrivacyDemo />
        </div>
      </div>
    </div>
  </section>

  <section id="selfhost" class="sec elevated">
    <div class="container">
      <div class="section-num">{sectionNo(6)} For the curious and the self-hosters</div>
      <h2 class="display-large section-title">Open source.<br />Host it yourself.</h2>
      <div class="grid-2col top">
        <div>
          <p class="view-label">What it is built on</p>
          <dl class="rest">
            <div>
              <dt>Encryption</dt>
              <dd>
                <b>Noise Protocol</b> + Ed25519 + ML-KEM. An encrypted channel per room, every message
                signed with your identity key; direct messages and invites add post-quantum ML-KEM.
              </dd>
            </div>
            <div>
              <dt>Identity</dt>
              <dd><b>BIP39</b> 12 words that derive your ed25519 keypair.</dd>
            </div>
            <div>
              <dt>Realtime</dt>
              <dd><b>WebRTC</b> Direct connections between devices.</dd>
            </div>
            <div>
              <dt>Media</dt>
              <dd><b>Mediasoup</b> A media server for group video, which it cannot see.</dd>
            </div>
            <div>
              <dt>Files</dt>
              <dd><b>WebTorrent</b> Device-to-device file sharing. Any size.</dd>
            </div>
            <div>
              <dt>Storage</dt>
              <dd>
                <b>IndexedDB</b> Your history lives on your devices. Works offline, syncs when you
                reconnect.
              </dd>
            </div>
          </dl>
        </div>
        <div>
          <p class="view-label">Run your own</p>
          <div class="terminal">
            <div class="terminal-body">
              <div class="tl">
                <span class="tp">$</span><span class="tc"
                  >git clone https://github.com/awful-org/awful.chat.git</span
                >
              </div>
              <div class="tl">
                <span class="tp">$</span><span class="tc">cd awful.chat &amp;&amp; cp .env.example .env</span>
              </div>
              <div class="tl">
                <span class="tp">$</span><span class="tc"
                  >docker compose -f docker-compose.dokploy.yml up -d</span
                >
              </div>
            </div>
          </div>
          <dl class="rest deploy-facts">
            <div>
              <dt>Open source</dt>
              <dd>Apache-2.0 licensed. Fork it. Audit it. Modify it.</dd>
            </div>
            <div>
              <dt>One compose file</dt>
              <dd>Works on any server with Docker. Firewall rules also need to be configured.</dd>
            </div>
            <div>
              <dt>Yours alone</dt>
              <dd>Your instance never talks to ours. We don't even need to know you exist.</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  </section>

  <section id="faq" class="sec">
    <div class="container">
      <div class="section-num">{sectionNo(7)} FAQ</div>
      <h2 class="display-large section-title">Common<br />questions.</h2>
      <div class="faq-list">
        {#each faqs as faq (faq.q)}
          <div>
            <h3 class="faq-q">{faq.q}</h3>
            <p class="faq-a">
              {faq.a}
              {#if faq.link}
                <a class="faq-link" href={faq.link.href} target="_blank" rel="noopener"
                  >{faq.link.label} &nearr;</a
                >
              {/if}
            </p>
          </div>
        {/each}
      </div>
    </div>
  </section>

  <section class="sec cta-section">
    <div>
      <h2 class="display-huge acc">Stop<br />being<br />watched.</h2>
      <div class="cta-buttons">
        <a class="btn btn-large" href="/app" onclick={(e) => go(e, false)}
          >Launch Awful.chat
          <svg
            width="22"
            height="22"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            viewBox="0 0 24 24"
            aria-hidden="true"><path d="M17 8l4 4m0 0l-4 4m4-4H3" /></svg
          >
        </a>
      </div>
      <p class="cta-hint">No signup required. Just generate your seed phrase and go.</p>
    </div>
  </section>

  <footer class="footer">
    <div class="footer-content container">
      <div>
        <div class="footer-logo">Awful<span class="acc">.chat</span></div>
        <div class="footer-tagline">Privacy is <u>not</u> optional.</div>
      </div>
      <div class="footer-links">
        <a href={GITHUB} target="_blank" rel="noopener">GitHub</a>
        <a href="{GITHUB}/tree/main/frontend/plugins#readme" target="_blank" rel="noopener"
          >Write a plugin</a
        >
        <a href="https://github.com/awful-org/awfully-awesome" target="_blank" rel="noopener"
          >Curated plugins</a
        >
        <a href="https://github.com/awful-org/awful-verify" target="_blank" rel="noopener"
          >Verify this instance</a
        >
      </div>
      <div class="footer-license">
        <a href={GITHUB} target="_blank" rel="noopener">Open source</a>,
        <a href="{GITHUB}/blob/main/LICENSE" target="_blank" rel="noopener">Apache-2.0</a>
      </div>
    </div>
  </footer>

  <!-- The flash: one white layer above the page. -->
  <div class="flash" bind:this={flash}></div>
</div>

<style>
  /* Everything here is scoped to this page; the variables live on its root,
     not on :root, so none of it reaches the app. */
  .landing {
    --bg: #0b0b0d;
    --fg: #f4f1ea;
    --muted: #9a978f;
    --accent: #00ff88;
    --plaster: #d8c4a0;
    --line: rgba(244, 241, 234, 0.12);
    --raise: #131316;
    --display: "Instrument Serif", "Iowan Old Style", Georgia, serif;
    --body: "Space Grotesk", system-ui, sans-serif;
    --mono: "JetBrains Mono", ui-monospace, Menlo, monospace;
    --gut: clamp(16px, 4vw, 48px);
    color-scheme: dark;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--body);
    font-size: 17px;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    overflow-x: clip;
    min-height: 100vh;
  }
  :focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
    border-radius: 4px;
  }

  /* Hero */
  .hero {
    position: relative;
    overflow: hidden;
  }
  .copy {
    position: relative;
    z-index: 2;
    padding: 7.5rem var(--gut) 0;
    text-align: center;
  }
  h1,
  h2 {
    font-family: var(--display);
    font-weight: 400;
    letter-spacing: -0.015em;
    margin: 0;
    text-wrap: balance;
  }
  h1 {
    font-size: clamp(54px, 8.4vw, 120px);
    line-height: 0.9;
    margin-bottom: 0;
  }
  .not {
    position: relative;
    font-style: italic;
    white-space: nowrap;
  }
  .not::after {
    content: "";
    position: absolute;
    left: -4%;
    right: -4%;
    top: 56%;
    height: 3px;
    background: var(--accent);
    transform: rotate(-3deg);
    border-radius: 2px;
  }
  .desc {
    color: var(--muted);
    max-width: calc(52ch + 2 * var(--gut));
    margin-inline: auto;
    padding: 8px var(--gut) 56px;
    text-align: center;
    text-wrap: balance;
  }
  .desc strong {
    color: var(--fg);
    font-weight: 500;
  }

  .art {
    position: relative;
    width: 100%;
    aspect-ratio: 200 / 102;
    margin-top: -2%;
  }
  .art canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 4%, #000 96%, transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, #000 4%, #000 96%, transparent 100%);
  }
  .cta {
    position: absolute;
    left: 50%;
    top: 64%;
    transform: translateX(-50%);
    z-index: 2;
    display: flex;
    gap: 12px;
    align-items: center;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    background: var(--accent);
    color: #06130c;
    border: 0;
    border-radius: 6px;
    padding: 14px 22px;
    font-family: var(--body);
    font-weight: 600;
    font-size: 16px;
    cursor: pointer;
    white-space: nowrap;
    text-decoration: none;
  }
  .btn:hover {
    filter: brightness(1.07);
  }
  /* Wide screens: the fresco is the whole first screen, from the very top,
     with the hands at its centre. The words sit over it on a soft shade. */
  @media (min-width: 900px) {
    .hero {
      height: 100svh;
      min-height: 680px;
    }
    .art {
      position: absolute;
      inset: 0;
      aspect-ratio: auto;
      margin: 0;
    }
    /* The mosaic over the eyes sits between the headline's shade and its
       letters: so the block itself is not a layer, its parts are. */
    .copy {
      padding-top: 6.5rem;
      z-index: auto;
    }
    .copy > * {
      position: relative;
      z-index: 3;
    }
    .art canvas + canvas {
      z-index: 2;
    }
    .copy::before {
      content: "";
      position: absolute;
      z-index: 1;
      inset: -12% -6% -30%;
      background: radial-gradient(closest-side, rgba(11, 11, 13, 0.88) 55%, rgba(11, 11, 13, 0));
      pointer-events: none;
    }
    .copy h1 {
      text-shadow:
        0 0 28px var(--bg),
        0 0 10px var(--bg);
    }
    .cta {
      top: 70%;
    }
    .desc {
      position: absolute;
      z-index: 2;
      left: 50%;
      transform: translateX(-50%);
      bottom: 2.25rem;
      padding-block: 0;
      width: 100%;
    }
    .hero::after {
      content: "";
      position: absolute;
      z-index: 1;
      left: 0;
      right: 0;
      bottom: 0;
      height: 30%;
      background: linear-gradient(to bottom, rgba(11, 11, 13, 0), rgba(11, 11, 13, 0.9) 55%, var(--bg));
      pointer-events: none;
    }
  }
  @media (max-width: 899px) {
    .art {
      aspect-ratio: auto;
      height: 340px;
      margin-top: 0;
    }
    .cta {
      top: 74%;
    }
    /* The phone screenshot's frame keeps its width and shape before the
       picture has loaded. Centred with auto margins in a grid cell it shrank
       to the image, which has no size until it arrives, so everything below
       it moved up when the live page took over from the pre-rendered one,
       and back down when the picture came in. */
    .shot-wrap {
      width: 100%;
    }
    .shot {
      aspect-ratio: auto 780 / 1600;
    }
  }

  /* Below the hero: plain evidence. The page's own heavy sans says it, the
     mono proves it, green is spent twice (the identity and the last word),
     and spacing does the grouping that boxes used to. */
  .container {
    max-width: 1280px;
    margin: 0 auto;
    width: 100%;
  }
  .sec {
    position: relative;
    padding: 8rem 2rem;
  }
  .elevated {
    background: var(--raise);
  }
  .acc {
    color: var(--accent);
  }
  .section-num {
    font-family: var(--mono);
    font-size: 0.8rem;
    color: var(--muted);
    margin-bottom: 1.5rem;
  }
  .copy .section-num {
    margin-bottom: 1.25rem;
  }
  .display-huge {
    font-family: var(--body);
    font-weight: 700;
    font-size: clamp(4.5rem, 15vw, 12rem);
    line-height: 0.9;
    letter-spacing: -0.04em;
    margin: 0;
  }
  .display-large {
    font-family: var(--body);
    font-weight: 700;
    font-size: clamp(2.5rem, 7vw, 5.25rem);
    line-height: 1;
    letter-spacing: -0.035em;
    margin: 0;
  }
  .section-desc {
    font-size: 1.125rem;
    color: var(--muted);
    margin-top: 2rem;
    line-height: 1.7;
    max-width: 520px;
  }
  .section-desc.small {
    font-size: 0.95rem;
    margin-top: 1.25rem;
  }
  .section-desc.wide {
    max-width: 640px;
    margin-top: 0;
  }
  .section-title {
    margin-bottom: 2.5rem;
  }
  .grid-2col {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 5rem;
    align-items: center;
  }
  .grid-2col.top {
    align-items: start;
  }
  .grid-2col.quick {
    margin-top: 4rem;
  }
  .grid-2col > *,
  .container {
    min-width: 0;
  }

  .nav {
    position: fixed;
    top: 1.5rem;
    left: 50%;
    transform: translateX(-50%);
    z-index: 100;
    display: flex;
    align-items: center;
    gap: 2rem;
    padding: 0.85rem 1.4rem;
    background: rgba(11, 11, 13, 0.86);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border: 1px solid var(--line);
    border-radius: 100px;
    white-space: nowrap;
  }
  .nav a {
    color: var(--muted);
    text-decoration: none;
    font-size: 0.875rem;
    transition: color 0.2s;
  }
  .nav a:hover {
    color: var(--fg);
  }
  .nav a.brand {
    color: var(--fg);
    font-weight: 600;
  }

  .claims span {
    white-space: nowrap;
  }
  .claims span + span::before {
    content: "·";
    margin-inline: 0.6em;
  }
  .claims {
    margin: 0;
    padding: 1.5rem 2rem;
    text-align: center;
    font-family: var(--mono);
    font-size: 0.85rem;
    color: var(--muted);
    border-block: 1px solid var(--line);
    text-wrap: balance;
  }

  /* One number that is the answer. */
  .zero {
    display: flex;
    align-items: center;
    gap: 1.25rem;
    margin-top: 3rem;
  }
  .zero b {
    font-weight: 700;
    font-size: 6rem;
    line-height: 0.8;
    letter-spacing: -0.04em;
    color: var(--accent);
    font-variant-numeric: tabular-nums;
  }
  .zero span {
    color: var(--muted);
    line-height: 1.4;
  }

  .terminal {
    background: #101013;
    border-radius: 8px;
    overflow: hidden;
    font-family: var(--mono);
    font-size: 0.875rem;
    min-width: 0;
  }
  .elevated .terminal {
    background: var(--bg);
  }
  .terminal-body {
    padding: 20px;
    overflow-x: auto;
  }
  .tl {
    display: flex;
    gap: 12px;
    margin-bottom: 8px;
    white-space: nowrap;
  }
  .tp {
    color: var(--muted);
  }
  .tc {
    color: var(--fg);
  }

  .view-label {
    font-size: 0.95rem;
    font-weight: 600;
    margin-bottom: 0.6rem;
  }
  .demo {
    min-width: 0;
  }

  /* The product, shown. The screenshot gets the room. */
  .app-grid {
    display: grid;
    grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.5fr);
    gap: 4rem;
    align-items: start;
  }
  .shot-wrap {
    display: block;
  }
  .shot {
    width: 100%;
    height: auto;
    display: block;
    border-radius: 10px;
    border: 1px solid var(--line);
  }
  .gets {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 1rem;
    color: var(--muted);
    line-height: 1.55;
    font-size: 1.05rem;
  }
  .gets b {
    color: var(--fg);
    font-weight: 600;
  }
  .phrase {
    background: var(--bg);
    border-radius: 14px;
    padding: 1.75rem;
    min-width: 0;
  }
  .words {
    list-style: none;
    counter-reset: w;
    margin: 0.5rem 0 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.6rem;
    font-family: var(--mono);
    font-size: 0.95rem;
  }
  .words li {
    counter-increment: w;
    background: #1d1d22;
    border-radius: 6px;
    padding: 0.6rem 0.75rem;
    display: flex;
    gap: 0.6rem;
  }
  .words li::before {
    content: counter(w);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    min-width: 1.2em;
  }
  .phrase-note {
    margin-top: 1.25rem;
    color: var(--muted);
    font-size: 0.9rem;
  }
  #selfhost .view-label {
    margin-bottom: 1.25rem;
  }

  .path {
    font-family: var(--mono);
    font-size: 0.85rem;
    color: var(--muted);
  }
  .item-title {
    font-size: 1.75rem;
    font-weight: 600;
    letter-spacing: -0.02em;
    margin: 0.4rem 0 0.8rem;
  }
  .item-desc {
    color: var(--muted);
    line-height: 1.7;
    max-width: 54ch;
  }
  .quick .btn {
    margin-top: 1.5rem;
  }

  .rest dt {
    font-family: var(--mono);
    font-size: 0.8rem;
    color: var(--muted);
  }
  .rest {
    margin: 0;
    display: grid;
    gap: 1.5rem;
  }
  .rest div {
    display: grid;
    grid-template-columns: 7rem minmax(0, 1fr);
    gap: 1.5rem;
    align-items: baseline;
  }
  .rest dd {
    margin: 0;
    color: var(--muted);
    line-height: 1.6;
  }
  .rest dd b {
    color: var(--fg);
    font-weight: 600;
    font-size: 1.2rem;
    letter-spacing: -0.01em;
    margin-right: 0.5rem;
  }
  .deploy-facts {
    margin-top: 2.5rem;
  }
  .deploy-facts dt {
    font-family: var(--body);
    font-size: 1rem;
    font-weight: 600;
    color: var(--fg);
  }

  .btn {
    box-shadow: none;
  }
  .btn-outline {
    background: transparent;
    color: var(--fg);
    border: 1px solid var(--line);
    font-weight: 500;
    border-radius: 6px;
  }
  .btn-outline:hover {
    border-color: var(--fg);
    filter: none;
  }
  .btn-large {
    font-size: 1.35rem;
    padding: 1.1rem 2.4rem;
  }

  .faq-list {
    max-width: 46rem;
    display: grid;
    gap: 2.5rem;
  }
  /* The questions sit in from the heading's edge, so they read as a list
     under it. */
  @media (min-width: 900px) {
    .faq-list {
      margin-left: 4rem;
    }
  }
  .faq-q {
    font-size: 1.2rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    margin: 0 0 0.5rem;
  }
  .faq-a {
    line-height: 1.65;
    color: var(--muted);
  }
  .faq-link {
    color: var(--fg);
    white-space: nowrap;
    text-decoration: underline;
    text-underline-offset: 4px;
  }

  .cta-section {
    text-align: center;
    padding-block: 10rem;
  }
  .cta-buttons {
    display: flex;
    justify-content: center;
    margin-top: 3rem;
  }
  .cta-hint {
    margin-top: 1.5rem;
    color: var(--muted);
  }

  .footer {
    border-top: 1px solid var(--line);
    padding: 3.5rem 2rem;
  }
  .footer-content {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 2rem;
  }
  .footer-logo {
    font-size: 1.5rem;
    font-weight: 600;
    margin-bottom: 0.4rem;
  }
  .footer-tagline,
  .footer-license {
    font-size: 0.875rem;
    color: var(--muted);
  }
  .footer-links {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 2.5rem;
  }
  .footer-links a {
    color: var(--muted);
    text-decoration: none;
    font-size: 0.875rem;
    transition: color 0.2s;
  }
  .footer-license a {
    color: inherit;
    text-decoration: none;
    transition: color 0.2s;
  }
  .footer-license a:hover,
  .footer-links a:hover {
    color: var(--fg);
  }

  @media (max-width: 900px) {
    .grid-2col {
      grid-template-columns: 1fr;
      gap: 3rem;
    }
    .nav {
      max-width: calc(100% - 2rem);
      gap: 1.25rem;
    }
    .nav a:not(.brand):not(.keep) {
      display: none;
    }
    .sec,
    .cta-section {
      padding: 5rem 1.25rem;
    }
    .terminal-body {
      -webkit-overflow-scrolling: touch;
      scrollbar-width: thin;
    }
    .terminal {
      position: relative;
    }
    .terminal::after {
      content: "";
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      width: 28px;
      background: linear-gradient(to right, rgba(16, 16, 19, 0), #101013);
      border-radius: 0 8px 8px 0;
      pointer-events: none;
    }
    .elevated .terminal::after {
      background: linear-gradient(to right, rgba(11, 11, 13, 0), var(--bg));
    }
    .tl:last-child {
      margin-bottom: 0;
    }
    .tc {
      padding-right: 28px;
    }
    /* Links a thumb can hit. */
    .nav {
      padding-block: 0.3rem;
    }
    .nav a {
      padding: 0.7rem 0.35rem;
    }
    .footer-links {
      gap: 0 1.5rem;
    }
    .footer-links a,
    .faq-a a {
      display: inline-block;
      padding-block: 0.7rem;
    }
    .claims {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 0.35rem 1.4rem;
      padding-inline: 1.25rem;
    }
    .claims span + span::before {
      content: none;
    }
    .shot-wrap {
      max-width: 300px;
      margin-inline: auto;
    }
    .zero b {
      font-size: 4.5rem;
    }
    .app-grid {
      grid-template-columns: 1fr;
      gap: 2.5rem;
    }
    .words {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .rest div {
      grid-template-columns: 1fr;
      gap: 0.25rem;
    }
    .display-huge {
      font-size: clamp(3.4rem, 19vw, 6rem);
    }
    .footer-content {
      flex-direction: column;
      text-align: center;
    }
    .footer-links {
      justify-content: center;
    }
    .btn-large {
      font-size: 1.1rem;
      padding: 1rem 2rem;
    }
  }

  /* The flash: one white layer above the page. */
  .flash {
    position: fixed;
    inset: 0;
    z-index: 20;
    pointer-events: none;
    opacity: 0;
    background: radial-gradient(
      circle at var(--fx, 50%) var(--fy, 50%),
      #fff 0,
      #fff var(--fr, 0px),
      rgba(255, 255, 255, 0) calc(var(--fr, 0px) * 2.6 + 40px)
    );
  }
  .flash:global(.full) {
    background: #fff;
  }
</style>
