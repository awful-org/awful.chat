/**
 * The landing page's hero: Michelangelo's "Creation of Adam" in characters,
 * on a canvas. Three layers (the plaster, Adam, God and his group), the two
 * figures on springs that close in as the pointer nears the button, the eyes
 * under a shifting mosaic on a second canvas, and, on the way into the app,
 * the fingers meeting. Still, it is a backdrop elsewhere (FrescoBackdrop):
 * posed, deaf to the pointer and the scroll - touching on the first screen
 * and Quick send, close in a quick call's lobby (Join call closes them),
 * apart and dim when you have left one.
 *
 * The picture is art.json, loaded on its own (Landing.svelte) so that nobody
 * who goes straight to a room downloads it.
 */

export interface FrescoEye {
  x: number;
  y: number;
  /** Colours of the cells the bar covers, row by row, as rrggbb. */
  rows: string[][];
}

export interface FrescoArt {
  w: number;
  h: number;
  /** [gap between the fingertips, their row, Adam's tip column, God's tip column] */
  tip: [number, number, number, number];
  /** One string per row: the character in each cell. */
  chars: string[];
  /** One string per row: each cell's colour as rgb, three hex digits. */
  cols: string[];
  /** One string per row: 0 the plaster, 1 Adam, 2 God and his group. */
  layer: string[];
  eyes?: Record<string, FrescoEye>;
}

export interface Fresco {
  /**
   * Bring the fingers together: finish the approach if the click came early,
   * then close them until they touch. Resolves with the point of contact in
   * viewport pixels, where the flash starts.
   */
  touch(): Promise<{ x: number; y: number }>;
  /** The light at the fingertips, 0 to 1. */
  setGlow(glow: number): void;
  /** After touch(): let go, and spring back to where they were posed. */
  part(): void;
  /** Back to rest: apart, unlit, ready again. */
  reset(): void;
  destroy(): void;
}

interface Body {
  x: number;
  v: number;
  k: number;
  c: number;
  y: number;
  vy: number;
}

interface Glim {
  x: number;
  y: number;
  id: number;
  born: number;
  life: number;
}

const FONT = '"JetBrains Mono", ui-monospace, Menlo, monospace';
const REST = 0.42;

export function createFresco(opts: {
  /** The box the picture covers. */
  box: HTMLElement;
  cv: HTMLCanvasElement;
  /** The canvas over it that carries the mosaic on the eyes. */
  ov: HTMLCanvasElement;
  /** The button the figures close in on. Not needed when still. */
  btn?: HTMLElement;
  art: FrescoArt;
  reduced: boolean;
  /** Posed from the start, and deaf to the pointer and the scroll. */
  still?: "touching" | "near" | "apart";
}): Fresco {
  const { box, cv, ov, btn, art: A, reduced, still } = opts;
  // Touching, the figures are fixed in place; the other poses keep their
  // springs, so that touch() can still close them.
  const fixed = still === "touching";
  const W = A.w,
    H = A.h;
  const [GAP, TIPY, AX, GX] = A.tip;
  const TIPX = (AX + GX + 1) / 2;
  const main = cv.getContext("2d")!;
  let ctx = main;
  const buf = document.createElement("canvas"),
    bctx = buf.getContext("2d")!;
  const K = W / 200; // the picture was tuned at 200 columns; cell distances scale with it
  // cells Adam and God start away from their places: at rest they span the page
  const SA = Math.round(13 * K),
    SG = Math.round(21 * K),
    START = Math.round(30 * K);
  const NEAR = Math.max(0, Math.floor((GAP - 3) / 2)); // cells inward when almost touching
  const TOUCH_A = Math.ceil(GAP / 2),
    TOUCH_G = Math.floor(GAP / 2) + 1;

  let cw = 6,
    ch = 12,
    layers: HTMLCanvasElement[] = [];
  let mask: HTMLCanvasElement,
    maskCtx: CanvasRenderingContext2D,
    maskData: ImageData,
    noise: Float32Array;
  let closer = 1;
  // On a wide screen the button sits between the fingertips, on their row,
  // and they reach for it instead of for each other: half its width, in
  // cells. 0 with no button (the backdrops) and on a phone.
  let hold = 0,
    placed = false;
  // Where each fingertip rests on the button's edge: Adam's offset, God's is
  // its mirror. With no button, where they touch each other.
  const rim = () => GAP / 2 - hold;
  const restA = () => (hold ? rim() - SA * 0.75 : -SA),
    restG = () => (hold ? -rim() + SG * 0.75 : SG);
  let target = 0,
    p = 0,
    touching = 0,
    glow = 0,
    busy = false,
    raf = 0,
    impact = false,
    last = 0,
    destroyed = false;
  // Each figure is a mass on a well-damped spring: it eases into motion and
  // eases to rest, and God's group is a touch slower. No overshoot.
  const adam: Body = { x: -SA, v: 0, k: 46, c: 12.5, y: 0, vy: 0 };
  const god: Body = { x: SG, v: 0, k: 30, c: 10.2, y: 0, vy: 0 };
  if (reduced) {
    adam.k = god.k = 400;
    adam.c = god.c = 40;
  }
  if (still === "touching") {
    target = p = 1;
    touching = 1;
    adam.x = TOUCH_A;
    god.x = TOUCH_A - GAP;
  } else if (still === "near") {
    target = p = 1;
    adam.x = NEAR;
    god.x = -NEAR;
  }
  // At rest, single characters of the fresco light up and fade, most of them
  // around the two hands: a hint that something is there, above the button.
  const glims: Glim[] = [];
  let nextGlim = 0;
  const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
  function spawnGlim(now: number) {
    for (let tries = 0; tries < 10; tries++) {
      const wide = Math.random() < 0.3;
      const x = Math.round(wide ? Math.random() * (W - 1) : TIPX + gauss() * 46);
      const y = Math.round(wide ? Math.random() * (H - 1) : TIPY + gauss() * 11);
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const id = +A.layer[y][x];
      if (!id || A.chars[y][x] === " ") continue;
      glims.push({ x, y, id, born: now, life: 900 + Math.random() * 1400 });
      return;
    }
  }
  function drawGlims(now: number, ox: number, oy: number, fade: number) {
    if (!glims.length || fade <= 0) return;
    ctx.globalCompositeOperation = "source-over";
    ctx.font = `500 ${Math.round(ch * 0.74)}px ${FONT}`;
    ctx.textBaseline = "top";
    ctx.textAlign = "center";
    for (let i = glims.length - 1; i >= 0; i--) {
      const g = glims[i],
        t = (now - g.born) / g.life;
      if (t >= 1) {
        glims.splice(i, 1);
        continue;
      }
      const f = g.id === 1 ? adam : god;
      const px = ox + (g.x + f.x) * cw + cw / 2,
        py = oy + (g.y + (g.id === 2 ? f.y : 0)) * ch + ch * 0.14;
      const a = Math.sin(t * Math.PI) ** 2 * fade;
      ctx.globalAlpha = a;
      ctx.fillStyle = "#" + A.cols[g.y].substr(g.x * 3, 3);
      ctx.fillText(A.chars[g.y][g.x], px, py);
      ctx.globalAlpha = a * 0.45;
      ctx.fillStyle = "#fff";
      ctx.fillText(A.chars[g.y][g.x], px, py);
    }
    ctx.globalAlpha = 1;
  }

  // The source picture ends at Adam's back. Past it the hill and the ground
  // carry on, invented: each row continues in its own colours, the hill
  // sloping down to the left and the ground running furthest, and both
  // thin out into loose marks instead of stopping at a straight edge.
  const PAD = Math.round(34 * K),
    ZOOM = 1.0;
  const hash = (x: number, y: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  // The eyes are hidden the way a face is in a photo: a coarse black and
  // white mosaic that keeps shifting. It is its own canvas over the
  // characters, and follows each figure as it moves.
  const octx = ov.getContext("2d")!;
  const lumOf = (hex: string) =>
    (parseInt(hex.substr(0, 2), 16) * 0.2126 +
      parseInt(hex.substr(2, 2), 16) * 0.7152 +
      parseInt(hex.substr(4, 2), 16) * 0.0722) /
    255;
  let eyeClock = 0,
    eyeLast = 0;
  function drawEyes(ox: number, oy: number) {
    if (ov.width !== cv.width || ov.height !== cv.height) {
      ov.width = cv.width;
      ov.height = cv.height;
    }
    octx.clearRect(0, 0, ov.width, ov.height);
    if (!A.eyes) return;
    // Dim and still with the figures at rest; it lights up and starts to
    // shift as the picture is revealed.
    const lit = ease(Math.min(1, p * 1.5)),
      wall = performance.now();
    if (!reduced) eyeClock += Math.min(50, wall - (eyeLast || wall)) * lit;
    eyeLast = wall;
    octx.globalAlpha = REST + (1 - REST) * lit;
    const now = eyeClock,
      B = 2 * cw;
    for (const id of [1, 2]) {
      const e = A.eyes[id];
      if (!e) continue;
      const f = id === 1 ? adam : god;
      const x0 = ox + (e.x + f.x) * cw,
        y0 = oy + (e.y + (id === 2 ? f.y : 0)) * ch;
      const R = Math.min(3, e.rows.length),
        C = e.rows[0].length; // a bar three blocks high
      octx.save();
      // tilted up to the right; blocks 20% smaller, the bar 15.5% wider
      octx.translate(x0 + (C * B) / 2, y0 + (R * ch) / 2);
      octx.rotate((-15 * Math.PI) / 180);
      octx.scale(0.924, 0.8);
      octx.translate((-C * B) / 2, (-R * ch) / 2);
      for (let j = 0; j < R; j++)
        for (let i = 0; i < C; i++) {
          // Each block drifts between its own tone and a neighbour's, and now
          // and then jumps, each on its own clock.
          const ph = hash(i + id * 31, j) * 6.283,
            step = Math.floor(now / 170 + hash(i, j + id * 17) * 9);
          const ni = Math.min(C - 1, Math.max(0, i + Math.round(Math.sin(now / 900 + ph) * 1.2)));
          const nj = Math.min(R - 1, Math.max(0, j + Math.round(Math.cos(now / 1100 + ph) * 0.8)));
          let v = lumOf(e.rows[nj][ni]);
          v = (v - 0.5) * 1.5 + 0.42 + (hash(i + step * 3.7, j + step * 1.3) - 0.5) * 0.28;
          const g8 = Math.round(Math.min(0.86, Math.max(0.05, v)) * 255);
          octx.fillStyle = `rgb(${g8},${g8},${g8})`;
          octx.fillRect(i * B, j * ch, B + 0.5, ch + 0.5);
        }
      octx.restore();
    }
  }
  function growLeft(g: CanvasRenderingContext2D) {
    const rows: number[] = [];
    for (let y = 0; y < H; y++) if (A.layer[y][0] === "1" && A.chars[y][0] !== " ") rows.push(y);
    if (!rows.length) return;
    const top = rows[0],
      span = Math.max(1, rows[rows.length - 1] - top);
    const LIGHT = "·:-~=";
    for (const y of rows) {
      const t = (y - top) / span;
      const len = Math.min(
        PAD,
        Math.round(
          K *
            (5 +
              24 * Math.pow(t, 1.25) +
              Math.sin((y * 0.9) / K) * 1.6 +
              Math.sin((y * 0.37) / K + 1) * 2.4)
        )
      );
      const cs = A.chars[y],
        ks = A.cols[y];
      for (let k = 1; k <= len; k++) {
        const f = k / len; // 0 at Adam's side, 1 at the far tip
        if (hash(k, y) < f * f * 0.85) continue; // thins out toward the tip
        let src = Math.floor(hash(k + 40, y) * 10);
        while (src < 12 && (cs[src] === " " || A.layer[y][src] !== "1")) src++;
        if (src >= 12) continue;
        const ch1 = f > 0.62 ? LIGHT[Math.floor(hash(k, y + 9) * LIGHT.length)] : cs[src];
        g.globalAlpha = 1 - 0.75 * f * f;
        g.fillStyle = "#" + ks.substr(src * 3, 3);
        g.fillText(ch1, (PAD - k) * cw + cw / 2, y * ch + ch * 0.14);
      }
    }
    g.globalAlpha = 1;
  }

  function build() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = box.getBoundingClientRect();
    if (!rect.width) return;
    // Wide screens: fit the width (a touch over, so the pair still reaches both
    // edges when they meet) and let the picture end short of the bottom, where
    // the page's fade takes over. Narrow: cover, cropped around the hands: a
    // phone shows a little over half the width, the two hands.
    const wide = rect.width > 900;
    cw = Math.max(
      4,
      Math.ceil(
        (wide
          ? Math.max((rect.width / W) * ZOOM, (rect.height / (H * 2)) * 0.8)
          : Math.max(rect.width / (W * 0.56), rect.height / (H * 2))) * dpr
      )
    );
    ch = cw * 2;
    cv.width = Math.round(rect.width * dpr);
    cv.height = Math.round(rect.height * dpr);
    hold = btn && wide ? (btn.offsetWidth * dpr) / cw / 2 + 0.6 : 0;
    // The page puts the button, and the words above it, on the fingertips' row.
    if (btn) box.parentElement?.style.setProperty("--tip-y", `${(artOy() + (TIPY + 0.5) * ch) / dpr}px`);
    if (hold && !placed && !busy) {
      placed = true;
      adam.x = restA();
      god.x = restG();
    }
    layers = [0, 1, 2].map((id) => {
      const off = id === 1 ? PAD : 0;
      const c = document.createElement("canvas");
      c.width = (W + off) * cw;
      c.height = H * ch;
      const g = c.getContext("2d")!;
      g.font = `500 ${Math.round(ch * 0.74)}px ${FONT}`; // smaller than the cell: air between the characters
      g.textBaseline = "top";
      g.textAlign = "center";
      for (let y = 0; y < H; y++) {
        const cs = A.chars[y],
          ks = A.cols[y],
          ls = A.layer[y];
        for (let x = 0; x < W; x++) {
          if (+ls[x] !== id || cs[x] === " ") continue;
          g.fillStyle = "#" + ks.substr(x * 3, 3);
          g.fillText(cs[x], (x + off) * cw + cw / 2, y * ch + ch * 0.14);
        }
      }
      if (id === 1) growLeft(g);
      return c;
    });
    mask = document.createElement("canvas");
    mask.width = W + 2 * START;
    mask.height = H;
    maskCtx = mask.getContext("2d")!;
    maskData = maskCtx.createImageData(mask.width, H);
    noise = new Float32Array(mask.width * H);
    const far = Math.hypot(W * 0.5 + START, H * 2 * 0.72);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < mask.width; x++) {
        const d = Math.hypot(x - START - TIPX, (y - H * 0.72) * 2) / far; // spreads from the button
        noise[y * mask.width + x] = Math.min(1, 0.55 * d + 0.45 * Math.random());
      }
    draw();
  }

  const ease = (t: number) => t * t * (3 - 2 * t);

  // the hands a little above the middle, never a gap at an edge
  const artOy = () =>
    Math.min(0, Math.max(cv.height - H * ch, Math.round(cv.height * 0.46 - TIPY * ch)));
  function draw() {
    if (!layers.length) return; // nothing built yet
    const reveal = ease(Math.min(1, p * 1.5));
    const ox = Math.round(cv.width / 2 - TIPX * cw);
    const oy = artOy(); // from the top when the picture is shorter than the box
    main.globalCompositeOperation = "source-over";
    main.clearRect(0, 0, cv.width, cv.height);
    // At rest the fresco is already there, quietly.
    main.globalAlpha = REST * 0.8;
    main.drawImage(layers[0], ox, oy); // the plaster's dots stay, dimmed like the figures
    main.globalAlpha = REST;
    main.drawImage(layers[1], ox + (adam.x - PAD) * cw, oy);
    main.drawImage(layers[2], ox + god.x * cw, oy + god.y * ch);
    main.globalAlpha = 1;
    drawEyes(ox, oy);
    if (reveal <= 0.001 && !glow) {
      drawGlims(performance.now(), ox, oy, 1);
      return;
    }
    if (buf.width !== cv.width || buf.height !== cv.height) {
      buf.width = cv.width;
      buf.height = cv.height;
    }
    ctx = bctx;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, buf.width, buf.height);
    ctx.globalAlpha = 0.8;
    ctx.drawImage(layers[0], ox, oy);
    ctx.globalAlpha = 1;
    ctx.drawImage(layers[1], ox + (adam.x - PAD) * cw, oy);
    ctx.drawImage(layers[2], ox + god.x * cw, oy + god.y * ch);
    if (reveal < 0.999) {
      const d = maskData.data,
        k = reveal * 1.3;
      for (let i = 0; i < noise.length; i++) {
        const a = (k - noise[i]) * 5;
        d[i * 4 + 3] = a <= 0 ? 0 : a >= 1 ? 255 : a * 255;
      }
      maskCtx.putImageData(maskData, 0, 0);
      ctx.globalCompositeOperation = "destination-in";
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(mask, ox - START * cw, oy, mask.width * cw, H * ch);
    }
    ctx = main;
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.drawImage(buf, 0, 0);
    if (glow > 0) {
      const gx = ox + (TIPX + (adam.x + god.x) / 2) * cw,
        gy = oy + (TIPY + 0.5) * ch;
      const r = cw * K * (3 + glow * 60);
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
      g.addColorStop(0, `rgba(255,255,255,${Math.min(1, glow * 2.2)})`);
      g.addColorStop(0.35, `rgba(255,250,230,${0.7 * glow})`);
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = g;
      ctx.fillRect(gx - r, gy - r, r * 2, r * 2);
    }
    ctx.globalCompositeOperation = "source-over";
    drawGlims(performance.now(), ox, oy, 1 - Math.min(1, reveal * 2.5));
  }

  function step(f: Body, goal: number, dt: number, k = f.k, c = f.c) {
    f.v += (k * (goal - f.x) - c * f.v) * dt;
    f.x += f.v * dt;
  }
  function tick(now: number) {
    raf = 0;
    if (destroyed) return;
    const dt = Math.min(0.033, last ? (now - last) / 1000 : 0.016);
    last = now;
    p += (target - p) * Math.min(1, dt * 7);
    if (Math.abs(target - p) < 0.002) p = target;
    const e = ease(Math.max(0, (target - 0.15) / 0.85));
    const sa = SA * closer,
      sg = SG * closer; // a phone starts the two a fifth nearer
    // Near: a cell short of each other, or of the button's edges.
    const nearA = hold ? rim() - 1 : NEAR,
      nearG = hold ? -rim() + 1 : -NEAR;
    const fromA = hold ? restA() : -sa,
      fromG = hold ? restG() : sg;
    const goalA = fromA + (nearA - fromA) * e,
      goalG = fromG + (nearG - fromG) * e;
    // Still, the figures stay where they were put: touching.
    for (let i = 0; i < (fixed ? 0 : 2); i++) {
      const h = dt / 2;
      if (touching && hold) {
        // Pressing on the button's edges.
        step(adam, rim() + 1, h, 120, 16);
        step(god, -rim() - 1, h, 90, 15);
      } else if (touching) {
        step(adam, TOUCH_A + 1, h, 120, 16);
        step(god, -TOUCH_G - 1, h, 90, 15);
      } else {
        step(adam, goalA, h);
        step(god, goalG, h);
      }
      if (hold) {
        // The fingers cannot pass into the button.
        const r = rim();
        if (adam.x > r) {
          adam.x = r;
          adam.v = Math.min(0, adam.v);
        }
        if (god.x < -r) {
          god.x = -r;
          god.v = Math.max(0, god.v);
        }
        if (touching && adam.x >= r - 0.05 && god.x <= -r + 0.05) impact = true;
      } else if (GAP + god.x - adam.x <= 0) {
        // The fingers cannot pass through each other.
        if (touching && adam.v - god.v > 0) impact = true;
        const mid = (adam.x + god.x + GAP) / 2;
        adam.x = mid;
        god.x = mid - GAP;
        adam.v = god.v = (adam.v + god.v * 2.4) / 3.4;
      }
      const swell = p > 0.25 && !touching && !reduced ? Math.sin(now / 1900) * 0.35 : 0;
      god.vy += (26 * (swell - god.y) - 10 * god.vy) * h;
      god.y += god.vy * h;
    }
    const idle = !reduced && !busy && p < 0.05 && layers.length > 0;
    if (idle && now >= nextGlim) {
      spawnGlim(now);
      nextGlim = now + 50 + Math.random() * 150;
    }
    // Scrolled out of sight, nothing is drawn: a pointer moving over the rest
    // of the page still lands here, and would repaint a canvas nobody sees.
    const seen = box.getBoundingClientRect().bottom > 0;
    if (seen) draw();
    const moving =
      Math.abs(adam.v) + Math.abs(god.v) + Math.abs(god.vy) > 0.02 ||
      (!fixed && Math.abs(adam.x - goalA) + Math.abs(god.x - goalG) > 0.02);
    // Revealed, the picture keeps moving (the swell, the blocks over the
    // eyes), so the loop keeps going; with reduced motion neither moves, and
    // it stops as soon as the figures are in place.
    const alive = p > 0.25 && !reduced;
    if (seen && (p !== target || moving || alive || busy || idle || glims.length))
      raf = requestAnimationFrame(tick);
    else last = 0;
  }
  const kick = () => {
    if (!raf && !destroyed) raf = requestAnimationFrame(tick);
  };

  let base = 0,
    lastY = scrollY;
  function fromPointer(ev: PointerEvent) {
    if (busy || !btn || ev.pointerType === "touch") return;
    const r = btn.getBoundingClientRect();
    const dx = Math.max(r.left - ev.clientX, 0, ev.clientX - r.right);
    const dy = Math.max(r.top - ev.clientY, 0, ev.clientY - r.bottom);
    target = Math.max(base, Math.min(1, 1 - (Math.hypot(dx, dy) - 12) / 520));
    kick();
  }
  // No pointer to follow on a touch screen: there the page's own scroll
  // brings the two together, and they meet within the first thumb's worth of it.
  const noHover = matchMedia("(hover: none)").matches;
  function fromScroll() {
    // Softly lit and apart at the top of the page; a short scroll closes the gap.
    const stacked = noHover || innerWidth < 900;
    closer = innerWidth < 900 ? 0.8 : 1;
    base = stacked ? 0.3 + 0.7 * Math.max(0, Math.min(1, scrollY / (innerHeight * 0.22))) : 0;
    if (!busy && (noHover || target < base)) target = base;
    // The blocks over the eyes shuffle with the scroll itself, as well as on their own.
    // With reduced motion as well: here they move only as far as the finger does.
    if (stacked) eyeClock += Math.min(400, Math.abs(scrollY - lastY) * 9);
    lastY = scrollY;
    kick();
  }
  const onLeave = () => {
    if (!busy) {
      target = base;
      kick();
    }
  };
  const onFocus = () => {
    if (!busy && btn?.matches(":focus-visible")) {
      target = 1;
      kick();
    }
  };

  if (!still) {
    addEventListener("pointermove", fromPointer, { passive: true });
    addEventListener("scroll", fromScroll, { passive: true });
    addEventListener("resize", fromScroll, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    btn?.addEventListener("focus", onFocus);
    btn?.addEventListener("blur", onLeave);
    fromScroll();
  }

  const resized = new ResizeObserver(() => build());
  const ready = () => {
    if (destroyed) return;
    build();
    resized.observe(box);
    // The button's width sets the gap between the fingers.
    if (btn) resized.observe(btn);
    kick();
  };
  // The characters are drawn in the page's monospace: wait for it, or the
  // picture is built from a fallback face and never redrawn.
  (document.fonts?.load ? document.fonts.load(`500 12px ${FONT}`) : Promise.resolve()).then(
    ready,
    ready
  );

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  return {
    async touch() {
      busy = true;
      kick();
      // 1. Finish the approach if the click came early (a tap, the keyboard, a fast pointer).
      target = 1;
      const s0 = performance.now();
      while (p < 0.985 && performance.now() - s0 < 1500) await wait(16);
      // 2. The fingers close.
      impact = false;
      touching = 1;
      const s1 = performance.now();
      while (!impact && performance.now() - s1 < 900) await wait(16);
      if (hold && btn) {
        // The light comes from the button they hold.
        const b = btn.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }
      const rect = cv.getBoundingClientRect(),
        scale = rect.height / cv.height;
      return {
        x: rect.left + (cv.width / 2 + ((adam.x + god.x) / 2) * cw) * scale,
        y: rect.top + (artOy() + (TIPY + 0.5) * ch) * scale,
      };
    },
    setGlow(g) {
      glow = g;
      kick();
    },
    part() {
      touching = 0;
      glow = 0;
      busy = false;
      kick();
    },
    reset() {
      touching = 0;
      glow = 0;
      busy = false;
      target = 0;
      p = 0;
      impact = false;
      Object.assign(adam, { x: restA(), v: 0, y: 0, vy: 0 });
      Object.assign(god, { x: restG(), v: 0, y: 0, vy: 0 });
      fromScroll();
      if (layers.length) draw();
    },
    destroy() {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      resized.disconnect();
      removeEventListener("pointermove", fromPointer);
      removeEventListener("scroll", fromScroll);
      removeEventListener("resize", fromScroll);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      btn?.removeEventListener("focus", onFocus);
      btn?.removeEventListener("blur", onLeave);
    },
  };
}
