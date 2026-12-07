/**
 * Writes the landing page, already rendered, to dist/prerender/: one file per
 * combination of the optional /qs and /qc pages (src/landing/prerender.ts).
 * Run by `pnpm build`, after vite build, which it needs: each file is
 * dist/index.html with the page's markup put inside the app's element, so it
 * loads exactly the scripts and stylesheet the shell does.
 *
 * nginx serves one of them for / and nothing else (nginx.conf, location = /);
 * the container copies the one its configuration names to landing.html at
 * start (docker-entrypoint.d/43-awful-landing.sh). Every other path, the link
 * cards included, still gets the shell with an empty #app.
 *
 * The page is compiled for the server by a second, small vite build into
 * dist-ssr/, with the same svelte options and asset naming as the real one:
 * its scoped class names and asset urls must come out the same, or the HTML
 * would name styles and pictures the bundle does not have. The run checks
 * that, and fails the build if it does not hold.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const SSR_OUT = join(ROOT, "dist-ssr");
export const MARK = "data-prerendered";
const EMPTY_APP = '<div id="app"></div>';

/**
 * The shell with the page inside its app element. Throws if the shell does
 * not have exactly one empty app element to fill.
 */
export function fillShell(shell, body) {
  const at = shell.indexOf(EMPTY_APP);
  if (at < 0 || shell.indexOf(EMPTY_APP, at + 1) >= 0) {
    throw new Error(`[prerender] the shell must have exactly one ${EMPTY_APP}`);
  }
  return (
    shell.slice(0, at) +
    `<div id="app"><div ${MARK}>${body}</div></div>` +
    shell.slice(at + EMPTY_APP.length)
  );
}

/**
 * What the build has to be able to say about a rendered page: it has the
 * heading and every FAQ question, every scoped class it uses exists in the
 * stylesheet, and every asset it names was built.
 */
export function checkPage(html, { css, faqQuestions, assetExists }) {
  const problems = [];
  if (!/<h1[\s>]/.test(html)) problems.push("no <h1>");
  for (const q of faqQuestions) {
    if (!html.includes(q)) problems.push(`FAQ question missing: ${q}`);
  }
  const classes = [...html.matchAll(/\sclass="([^"]*)"/g)].flatMap(([, c]) =>
    c.split(/\s+/).filter((name) => /^svelte-[a-z0-9]+$/.test(name))
  );
  for (const cls of new Set(classes)) {
    if (!css.includes(`.${cls}`)) problems.push(`class ${cls} is not in the stylesheet`);
  }
  for (const [, url] of html.matchAll(/(?:src|srcset|href)="(\/assets\/[^"]+)"/g)) {
    if (!assetExists(url)) problems.push(`${url} was not built`);
  }
  return problems;
}

/** The FAQ questions as index.html's structured data lists them. */
export function structuredFaqQuestions(shell) {
  for (const [, json] of shell.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    const data = JSON.parse(json);
    if (data["@type"] === "FAQPage") {
      return data.mainEntity.map((q) => escapeHtml(q.name));
    }
  }
  return [];
}

/** As svelte/server writes text: the questions are compared as they appear in the HTML. */
function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

async function main() {
  if (!existsSync(join(DIST, "index.html"))) {
    console.error("[prerender] no dist/index.html - run this after vite build");
    process.exit(1);
  }
  const { build } = await import("vite");
  const { svelte } = await import("@sveltejs/vite-plugin-svelte");
  await build({
    configFile: false,
    root: ROOT,
    logLevel: "warn",
    mode: "production",
    publicDir: false,
    plugins: [svelte()],
    resolve: { alias: { $lib: join(ROOT, "src/lib") } },
    build: {
      ssr: "src/landing/prerender.ts",
      outDir: SSR_OUT,
      emptyOutDir: true,
      rollupOptions: {
        output: {
          entryFileNames: "prerender.mjs",
          assetFileNames: "assets/[name]-[hash].[ext]",
        },
      },
    },
  });

  const { renderLanding, LANDING_VARIANTS } = await import(
    pathToFileURL(join(SSR_OUT, "prerender.mjs")).href
  );
  const shell = readFileSync(join(DIST, "index.html"), "utf8");
  const cssHref = shell.match(/href="(\/assets\/index-[^"]+\.css)"/)?.[1];
  if (!cssHref) throw new Error("[prerender] the shell names no stylesheet");
  const css = readFileSync(join(DIST, cssHref), "utf8");
  const faqQuestions = structuredFaqQuestions(shell);
  const assetExists = (url) => existsSync(join(DIST, url));

  mkdirSync(join(DIST, "prerender"), { recursive: true });
  const failures = [];
  for (const [file, flags] of Object.entries(LANDING_VARIANTS)) {
    const html = fillShell(shell, renderLanding(flags));
    const problems = checkPage(html, { css, faqQuestions, assetExists });
    if (problems.length) failures.push(`${file}:\n  ${problems.join("\n  ")}`);
    writeFileSync(join(DIST, "prerender", file), html);
  }
  if (failures.length) {
    console.error(`[prerender] the pre-rendered landing page does not match the build:\n${failures.join("\n")}`);
    process.exit(1);
  }
  console.log(`[prerender] wrote ${Object.keys(LANDING_VARIANTS).length} landing pages to dist/prerender/`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
