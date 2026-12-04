import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin, type Rollup } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import path from "path";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { VitePWA } from "vite-plugin-pwa";
import { noiseSuppressionAudioWorkletVitePlugin } from "@workadventure/noise-suppression/vite";
import pkg from "./package.json";
// @ts-expect-error - plain .mjs, no types, and this file is not type-checked
import { resolveCommit } from "./scripts/git-commit.mjs";

/**
 * The chunks (and their CSS) each page outside the startup bundle needs
 * (src/pages.ts), written into index.html for main.ts, which starts
 * downloading the current page's while /config.json is still being read.
 * Only what the entry does not already load, and as inert JSON: the CSP
 * allows no inline script, and nothing of the page may run before the
 * configuration is in.
 */
function pageChunks(pages: Record<string, string>): Plugin {
  let base = "/";
  return {
    name: "awful:page-chunks",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        if (!bundle) return;
        const chunks = Object.values(bundle).filter(
          (output): output is Rollup.OutputChunk => output.type === "chunk"
        );
        const closure = (roots: Rollup.OutputChunk[]) => {
          const seen = new Set<string>();
          const visit = (chunk: Rollup.OutputChunk) => {
            if (seen.has(chunk.fileName)) return;
            seen.add(chunk.fileName);
            for (const file of chunk.imports) {
              const next = bundle[file];
              if (next?.type === "chunk") visit(next);
            }
          };
          roots.forEach(visit);
          return seen;
        };
        const withCss = (files: Set<string>) => {
          const all = new Set(files);
          for (const file of files) {
            const output = bundle[file];
            if (output?.type !== "chunk") continue;
            for (const css of output.viteMetadata?.importedCss ?? []) all.add(css);
          }
          return all;
        };
        const startup = withCss(closure(chunks.filter((chunk) => chunk.isEntry)));
        const lists: Record<string, string[]> = {};
        for (const [page, source] of Object.entries(pages)) {
          const chunk = chunks.find((c) => c.facadeModuleId?.endsWith(source));
          // A renamed page would quietly lose its preload; say so instead.
          if (!chunk) throw new Error(`[page-chunks] no chunk for ${source}`);
          lists[page] = [...withCss(closure([chunk]))]
            .filter((file) => !startup.has(file))
            .map((file) => base + file);
        }
        return [
          {
            tag: "script",
            attrs: { type: "application/json", id: "page-chunks" },
            children: JSON.stringify(lists),
            injectTo: "head",
          },
        ];
      },
    },
  };
}

export default defineConfig(({ mode }) => ({
  // Read VITE_* vars from the repo-root .env so bare `pnpm dev` works
  // outside docker. A production build must not inline any of them - see
  // src/lib/runtime-config.ts - so only the DEV branch there reads them, and
  // CI greps the built output to keep it that way.
  envDir: "..",
  define: {
    global: "globalThis",
    // The app's version, straight from package.json at build time.
    __APP_VERSION__: JSON.stringify(pkg.version),
    // Best-effort commit hash: pre-1.0 every deploy shares the version, so
    // the hash is what actually identifies a build. Read from .git - see
    // scripts/git-commit.mjs. Empty when the build has no repository to
    // read, and the UI then omits it.
    __APP_COMMIT__: JSON.stringify(resolveCommit()),
    // Full release identity, shared with injectManifest's worker build. Do not
    // use package.version: all pre-1.0 deployments currently say 0.0.0.
    __APP_BUILD_ID__: JSON.stringify(resolveCommit({ full: true })),
  },
  plugins: [
    tailwindcss(),
    svelte(),
    nodePolyfills(),
    // Dev server only: serves DeepFilterNet3's worklet, WASM and model raw,
    // because Vite's transform would break a module run by addModule(). A
    // build emits the three as hashed assets on its own.
    noiseSuppressionAudioWorkletVitePlugin(),
    pageChunks({
      app: "/src/lib/components/AppView.svelte",
      gate: "/src/lib/components/IdentityGate.svelte",
      qs: "/src/lib/components/QuickSend.svelte",
      qc: "/src/lib/components/QuickCall.svelte",
    }),
    VitePWA({
      registerType: "prompt",
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      injectManifest: {
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        // Keep the install payload small. These are cached at runtime by sw.ts
        // the first time they are used instead of being downloaded up front on
        // every install and every update.
        globIgnores: [
          "**/node_modules/**/*",
          "assets/langs/**", // ~300 shiki language chunks, ~8 MB
          "assets/lazy/**", // shiki themes + the oniguruma wasm engine
          "audio-worklet.js", // DTLN wasm, ~8 MB
          // DeepFilterNet3's wasm, ~15 MB - over the size limit above, which
          // fails the build. Fetched on first use, like its ~8 MB model.
          "assets/df_bg-*.wasm",
          "third-party-notices.txt", // ~500 KB of license texts, on demand
          // The landing page pre-rendered for crawlers (scripts/
          // prerender-landing.mjs). Only nginx serves it, for / alone; the
          // worker answers every navigation with the shell, as before.
          "prerender/**",
          // Instance configuration, deliberately NOT part of the build. A
          // precache entry carries the file's revision hash, so including it
          // would put each instance's own relay and sfu back into sw.js and
          // undo exactly what serving it separately buys - and the app would
          // then read a config frozen at install time.
          "config.json",
        ],
      },
      // Files in public/ that the precache globs do not pick up on their own.
      // sounds/ and logo.svg are here because both are wanted at the exact
      // moment the network is least likely to be there: the ring plays when a
      // call arrives, and logo.svg is the mask icon. Fetched on demand they
      // were silent (or blank) on a cold offline launch, which is the launch a
      // PWA exists for. They total a few KB.
      includeAssets: [
        "favicon.ico",
        // The waiting tab's icon (tab-icon.ts): it swaps in while another tab
        // holds the node, which is no time to find it missing.
        "favicon-held.png",
        "apple-touch-icon-180x180.png",
        "sounds/*",
        "logo.svg",
      ],
      manifest: {
        name: "Awful.chat",
        short_name: "Awful.chat",
        description:
          "End-to-end encrypted P2P chat with voice, video, and file sharing. Open source. No accounts, no phone numbers, no personal data required.",
        // NEVER change this id. Browsers key installed PWAs by it: the one
        // historical change ("awfulchat" -> "/") is why some devices carry
        // two Awful.chat icons - each id is a separate app to the OS, and
        // no code can merge or remove an already-installed one.
        id: "/",
        scope: "/",
        start_url: "/app",
        display: "standalone",
        background_color: "#09090b",
        // Matches the <meta name="theme-color"> in index.html - a green chrome
        // around a near-black app looked like a rendering bug.
        theme_color: "#09090b",
        lang: "en",
        icons: [
          {
            src: "pwa-64x64.png",
            sizes: "64x64",
            type: "image/png",
          },
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "maskable-icon-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
        dir: "ltr",
        // No orientation lock: video calls and screen share are usable in
        // landscape, and locking to portrait fought the user on tablets.
        display_override: ["standalone", "minimal-ui"],
        categories: ["entertainment", "social"],
        // Android shows the richer install dialog only when both form factors
        // are present.
        screenshots: [
          {
            src: "screenshot-wide.png",
            sizes: "1280x800",
            type: "image/png",
            form_factor: "wide",
            label: "A room in Awful.chat on desktop",
          },
          {
            src: "screenshot-narrow.png",
            sizes: "412x892",
            type: "image/png",
            form_factor: "narrow",
            label: "A room in Awful.chat on mobile",
          },
        ],
        // Share targets and web+awfl links should surface the running app
        // instead of opening a second copy of it.
        launch_handler: { client_mode: ["navigate-existing", "auto"] },
        // Double-clicking a backup file opens the app straight into the
        // restore flow (consumed via launchQueue in AppView).
        file_handlers: [
          {
            action: "/app",
            accept: { "application/awful-backup": [".awfulbackup"] },
          },
        ],
        shortcuts: [
          {
            name: "New room",
            short_name: "New room",
            description: "Create or join a room",
            url: "/app?new=1",
            icons: [{ src: "pwa-192x192.png", sizes: "192x192" }],
          },
          {
            name: "Pair a device",
            short_name: "Pair",
            description: "Sync this account to another device",
            url: "/app?sync=1",
            icons: [{ src: "pwa-192x192.png", sizes: "192x192" }],
          },
        ],
        share_target: {
          action: "/share-target",
          method: "POST",
          enctype: "multipart/form-data",
          params: {
            title: "title",
            text: "text",
            url: "url",
            files: [
              {
                name: "files",
                accept: [
                  "image/*",
                  "video/*",
                  "audio/*",
                  "text/plain",
                  "application/pdf",
                ],
              },
            ],
          },
        } as const,
        handle_links: "preferred",
        protocol_handlers: [
          {
            protocol: "web+awfl",
            // Protocol payloads can contain room capabilities. Keep them out
            // of HTTP request paths, server logs and Referer headers.
            url: "/r/#%s",
          },
        ],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        entryFileNames: "assets/[name]-[hash].js",
        // Shiki ships one chunk per language. Park them in their own directory
        // so the service worker can leave them out of the precache and fetch
        // them on demand (see globIgnores above).
        chunkFileNames: (chunk) => {
          const id = chunk.facadeModuleId ?? "";
          if (/[\\/](@shikijs[\\/]langs|shiki[\\/]dist[\\/]langs)[\\/]/.test(id))
            return "assets/langs/[name]-[hash].js";
          // Same trick for the other on-demand heavyweights: 70 shiki theme
          // chunks (only github-dark is ever loaded) and the oniguruma wasm
          // engine. Together they were a large share of the precache,
          // re-downloaded on every deploy by sessions that never used them.
          //
          // webtorrent is deliberately NOT in this list. It was, and it never
          // actually took effect - this rule reads chunk.facadeModuleId, and
          // a vendor chunk split out by dependency has none, so the test ran
          // against "" and the chunk landed eagerly anyway. Keeping it eager
          // is the right answer regardless: images and files are the common
          // path, and paying 687 KB at install beats stalling the first time
          // somebody sends a picture. The config now says what happens.
          if (
            /[\\/](@shikijs[\\/]themes|shiki[\\/]dist[\\/]themes)[\\/]|[\\/]@shikijs[\\/]engine-oniguruma[\\/]|[\\/]shiki[\\/]dist[\\/]wasm/.test(
              id
            )
          )
            return "assets/lazy/[name]-[hash].js";
          return "assets/[name]-[hash].js";
        },
        assetFileNames: "assets/[name]-[hash].[ext]",
      },
    },
  },
  resolve: {
    alias: {
      $lib: path.resolve("./src/lib"),
      webtorrent: "webtorrent/webtorrent.min.js",
    },
  },
  server:
    mode === "development"
      ? {
          proxy: {
            "/klipy": "http://relay:8081",
            "/og": "http://relay:8081",
          },
        }
      : {},
}));
