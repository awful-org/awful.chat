<script lang="ts">
  import catClip from "./assets/cat.jpg";

  // That nobody in the middle can read you, shown with real encryption: your
  // own words, and the frames of a call, sealed on this page with AES-GCM
  // under a key that never leaves it.

  let { reduced }: { reduced: boolean } = $props();

  let root: HTMLDivElement;
  let inp: HTMLInputElement;
  let vidOut: HTMLCanvasElement;
  let vidMid: HTMLCanvasElement;

  let friend = $state("");
  let middle = $state("");
  // Without WebCrypto the demo still shows the idea, but does not claim it is real.
  let real = $state(true);

  // Your own words, really encrypted here, as anyone in the middle gets them.
  const SAMPLE = "meet me at the old pier, 8pm";
  let textKey: CryptoKey | null = null;
  let seq = 0;
  let auto: ReturnType<typeof setInterval> | undefined;
  let touched = false;
  const hex = (buf: ArrayBuffer | Uint8Array) =>
    [...new Uint8Array(buf)]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
      .replace(/(.{4})/g, "$1 ")
      .trim();

  async function show() {
    const text = inp.value,
      n = ++seq;
    if (!text) {
      friend = "";
      middle = "";
      return;
    }
    try {
      textKey ||= await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        textKey,
        new TextEncoder().encode(text)
      );
      const opened = new TextDecoder().decode(
        await crypto.subtle.decrypt({ name: "AES-GCM", iv }, textKey, sealed)
      );
      if (n !== seq) return;
      middle = hex(sealed);
      friend = opened;
    } catch {
      real = false;
      friend = text;
      middle = hex(crypto.getRandomValues(new Uint8Array(text.length + 16)));
    }
  }

  function onInput() {
    touched = true;
    clearInterval(auto);
    void show();
  }
  function onFocus() {
    if (touched) return;
    touched = true;
    clearInterval(auto);
    inp.value = "";
    void show();
  }
  function startTyping() {
    if (touched) return;
    clearInterval(auto);
    if (reduced) {
      inp.value = SAMPLE;
      void show();
      return;
    }
    inp.value = "";
    void show();
    let i = 0;
    auto = setInterval(() => {
      inp.value = SAMPLE.slice(0, ++i);
      void show();
      if (i >= SAMPLE.length) clearInterval(auto);
    }, 75);
  }

  // The same for video: a small call tile, and the bytes of each of its
  // frames after encryption, drawn as pixels. Encrypted data is noise, so
  // the server's side of a call is static.
  //
  // The call tile plays a short clip: a cat, far too close to the camera,
  // waving hello. Its frames sit side by side in one image.
  const CLIP = { n: 50, cols: 8, w: 320, h: 180, ms: 50 };
  let sprite: HTMLImageElement | null = null;
  let vidRaf = 0,
    lastFrame = 0,
    lastSeal = 0,
    sealing = false;
  let vidKey: CryptoKey | null = null;
  let g: CanvasRenderingContext2D, m: CanvasRenderingContext2D, sg: CanvasRenderingContext2D;
  let small: HTMLCanvasElement, img: ImageData;

  function loadSprite() {
    if (sprite) return;
    sprite = new Image();
    sprite.src = catClip;
  }

  function scene(t: number) {
    const W = vidOut.width,
      H = vidOut.height;
    if (!sprite || !sprite.complete || !sprite.naturalWidth) {
      g.fillStyle = "#15171c";
      g.fillRect(0, 0, W, H);
      return;
    }
    const i = Math.floor((t * 1000) / CLIP.ms) % CLIP.n;
    g.drawImage(
      sprite,
      (i % CLIP.cols) * CLIP.w,
      Math.floor(i / CLIP.cols) * CLIP.h,
      CLIP.w,
      CLIP.h,
      0,
      0,
      W,
      H
    );
    g.fillStyle = "rgba(0,0,0,.6)";
    g.fillRect(8, H - 26, 98, 18); // the name on the tile
    g.fillStyle = "#f1eee8";
    g.font = "500 11px ui-monospace, Menlo, monospace";
    g.textBaseline = "middle";
    g.fillText("Michelangelo", 15, H - 16.5);
  }

  async function seal() {
    if (sealing) return;
    sealing = true;
    sg.drawImage(vidOut, 0, 0, small.width, small.height);
    const px = sg.getImageData(0, 0, small.width, small.height).data,
      n = small.width * small.height;
    const frame = new Uint8Array(n);
    for (let i = 0; i < n; i++)
      frame[i] = (px[i * 4] * 77 + px[i * 4 + 1] * 150 + px[i * 4 + 2] * 29) >> 8;
    let bytes: Uint8Array;
    try {
      vidKey ||= await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
      ]);
      bytes = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: crypto.getRandomValues(new Uint8Array(12)) },
          vidKey,
          frame
        )
      );
    } catch {
      real = false;
      bytes = new Uint8Array(n);
      for (let o = 0; o < n; o += 65536)
        crypto.getRandomValues(bytes.subarray(o, Math.min(n, o + 65536)));
    }
    for (let i = 0; i < n; i++) {
      const v = bytes[i];
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    m.putImageData(img, 0, 0);
    sealing = false;
  }

  function frame(now: number) {
    vidRaf = requestAnimationFrame(frame);
    if (now - lastFrame >= CLIP.ms - 4) {
      lastFrame = now;
      scene(now / 1000);
    }
    // the static changes about 10 times a second
    if (now - lastSeal >= 96) {
      lastSeal = now;
      void seal();
    }
  }

  function startVideo() {
    cancelAnimationFrame(vidRaf);
    loadSprite();
    if (reduced) {
      const still = () => {
        scene(0.4);
        void seal();
      };
      if (sprite!.complete) still();
      else sprite!.addEventListener("load", still, { once: true });
      return;
    }
    vidRaf = requestAnimationFrame(frame);
  }

  $effect(() => {
    g = vidOut.getContext("2d")!;
    m = vidMid.getContext("2d")!;
    small = document.createElement("canvas");
    small.width = vidMid.width;
    small.height = vidMid.height;
    sg = small.getContext("2d", { willReadFrequently: true })!;
    img = m.createImageData(vidMid.width, vidMid.height);

    // The clip is fetched a screen before the demo comes into view.
    const near = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          loadSprite();
          near.disconnect();
        }
      },
      { rootMargin: "100% 0px" }
    );
    near.observe(root);

    const seen = new IntersectionObserver((es) => {
      const visible = es.some((e) => e.isIntersecting);
      clearInterval(auto);
      cancelAnimationFrame(vidRaf);
      if (visible) {
        startTyping();
        startVideo();
      }
    });
    seen.observe(root);

    return () => {
      near.disconnect();
      seen.disconnect();
      clearInterval(auto);
      cancelAnimationFrame(vidRaf);
    };
  });
</script>

<div class="try" bind:this={root}>
  <label for="try-in">Type anything</label>
  <input
    id="try-in"
    type="text"
    autocomplete="off"
    spellcheck="false"
    maxlength="60"
    bind:this={inp}
    oninput={onInput}
    onfocus={onFocus}
  />
  <div class="try-row">
    <span class="who">Your friend gets</span>
    <div class="bubble">{friend}</div>
  </div>
  <div class="try-row">
    <span class="who">Anyone in the middle gets</span>
    <code>{middle}</code>
  </div>
  <div class="vid">
    <figure>
      <figcaption class="who">On a video call, your friend sees</figcaption>
      <!-- HTML lets a canvas take any role; these two are pictures, and say so. -->
      <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
      <canvas
        bind:this={vidOut}
        width="320"
        height="180"
        role="img"
        aria-label="A cat with its face right up against the camera, and a waving hand emoji"
      ></canvas>
    </figure>
    <figure>
      <figcaption class="who">Our server carries</figcaption>
      <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
      <canvas
        class="static"
        bind:this={vidMid}
        width="96"
        height="54"
        role="img"
        aria-label="Static: the same frames, encrypted"
      ></canvas>
    </figure>
  </div>
  <p class="try-note" hidden={!real}>
    Both are real: encrypted on this page, just now, with a key that never left it.
  </p>
</div>

<style>
  .try {
    display: grid;
    gap: 1.5rem;
  }
  label,
  .who {
    font-family: var(--mono);
    font-size: 0.8rem;
    color: var(--muted);
  }
  input {
    font: inherit;
    font-size: 1.35rem;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 0.9rem 1rem;
    width: 100%;
    margin-top: -0.9rem;
  }
  input:focus-visible {
    outline: 2px solid var(--fg);
    outline-offset: 2px;
  }
  .try-row {
    display: grid;
    gap: 0.5rem;
    justify-items: start;
    min-height: 4.6rem;
    align-content: start;
  }
  .bubble {
    align-self: flex-start;
    max-width: 100%;
    background: #1d1d22;
    border-radius: 14px 14px 14px 4px;
    padding: 0.65rem 0.9rem;
    font-size: 1.1rem;
    line-height: 1.35;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 2.65rem;
  }
  .bubble:empty,
  code:empty {
    visibility: hidden;
  }
  code {
    font-family: var(--mono);
    font-size: 0.85rem;
    line-height: 1.7;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .try-note {
    color: var(--muted);
    font-size: 0.95rem;
  }
  .try-note[hidden] {
    display: none;
  }
  .vid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1rem;
  }
  figure {
    margin: 0;
    display: grid;
    gap: 0.5rem;
    min-width: 0;
  }
  canvas {
    display: block;
    width: 100%;
    aspect-ratio: 16 / 9;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: #000;
  }
  .static {
    image-rendering: pixelated;
  }
  @media (max-width: 900px) {
    .bubble {
      padding: 0.55rem 0.7rem;
    }
  }
  @media (max-width: 520px) {
    .vid {
      grid-template-columns: 1fr;
    }
  }
</style>
