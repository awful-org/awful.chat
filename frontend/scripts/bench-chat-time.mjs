// From frontend: TZ=America/New_York LANG=en_US.UTF-8 node scripts/bench-chat-time.mjs
import assert from "node:assert/strict";
import { formatTime } from "../src/lib/chat-time.ts";

// Original ChatView and FloatingDmPanel helper.
function before(ts) {
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function measure(fn, timestamps) {
  const start = performance.now();
  const labels = timestamps.map(fn);
  return { labels, ms: performance.now() - start };
}

console.log(process.version, Intl.DateTimeFormat().resolvedOptions());
// Alternating authors: every row starts a group. One MAX_ROWS window,
// then ten windows' worth of distinct messages mounted while scrolling.
for (const [rows, seconds] of [[200, 5], [200, 90], [2000, 5], [2000, 90]]) {
  const timestamps = Array.from({ length: rows }, (_, i) =>
    Date.UTC(2026, 10, 1, 4) + i * seconds * 1000
  );
  const samples = { original: [], cold: [], revisit: [] };
  for (let i = -5; i < 31; i++) {
    // New module outside timing: empty label cache and no formatter.
    const fresh = await import(`../src/lib/chat-time.ts?run=${rows}-${seconds}-${i}`);
    const results = {
      original: measure(before, timestamps),
      cold: measure(fresh.formatTime, timestamps),
      revisit: measure(formatTime, timestamps),
    };
    for (const [name, result] of Object.entries(results)) {
      assert.deepEqual(result.labels, results.original.labels);
      if (i >= 0) samples[name].push(result.ms);
    }
  }
  const median = (values) => values.sort((a, b) => a - b)[15];
  for (const [name, values] of Object.entries(samples)) {
    const ms = median(values);
    console.log(`${rows} rows, ${seconds}s spacing, ${name}: ${ms.toFixed(6)} ms, ${(median(samples.original) / ms).toFixed(2)}x`);
  }
}
