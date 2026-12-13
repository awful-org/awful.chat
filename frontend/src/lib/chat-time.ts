// Only the local hour and minute are displayed. Let Date handle the current
// time zone (including DST), and Intl handle the locale's digits, separators
// and midnight convention. Format on a fixed UTC day so a system zone change
// can't leave a cached formatter using yesterday's zone.
const labels: string[] = [];
let formatter: Intl.DateTimeFormat | undefined;

if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => {
    labels.length = 0;
    formatter = undefined;
  });
}

export function formatTime(ts: number): string {
  const date = new Date(ts);
  const minute = date.getHours() * 60 + date.getMinutes();
  // Date#toLocaleTimeString returns this where Intl.format would throw.
  if (Number.isNaN(minute)) return "Invalid Date";
  const cached = labels[minute];
  if (cached !== undefined) return cached;
  formatter ??= new Intl.DateTimeFormat([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return (labels[minute] = formatter.format(minute * 60_000));
}
