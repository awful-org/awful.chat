<script lang="ts" module>
  // The last limits chosen, kept for the page: picking 10 people / 10 min,
  // then going back or letting the code run out, should not mean entering
  // them again.
  let lastPeople = 1;
  let lastMinutes = 5;
</script>

<script lang="ts">
  /**
   * The limits a short code is made with: how many people may join with it
   * and how long it lives. One panel for the invite dialog and the "Room
   * created" card, so the two cannot drift. The relay holds the code to the
   * same limits whatever this asks (relay/pairing.go).
   */
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { PAIRING_MAX_USES, pairingLimits } from "$lib/room-security/invitation-pairing";

  interface Props {
    busy?: boolean;
    onSubmit: (limits: { uses: number; ttlMs: number }) => void;
    /** Shown as a Back button when the panel was opened from something else. */
    onBack?: () => void;
  }
  let { busy = false, onSubmit, onBack }: Props = $props();

  let people = $state<number | null>(lastPeople);
  let minutes = $state(lastMinutes);
  const PEOPLE_PICKS = [1, 5, 10, 20];
  const MINUTE_PICKS = [1, 5, 10, 30];
  const peopleId = $props.id();

  /** The typed number, whole and within 1..25 (an empty field is one person). */
  function peopleCount(): number {
    return pairingLimits({ uses: people ?? 1 }).uses;
  }

  // One control: the presets and, at the end of the same row, a field for any
  // other count up to the relay's limit. The field holds only a number the
  // presets do not, so a picked preset is not shown twice.
  const isPick = (n: number | null) => n !== null && PEOPLE_PICKS.includes(n);
  let otherPeople = $state<number | null>(isPick(lastPeople) ? null : lastPeople);

  function submit(): void {
    people = lastPeople = peopleCount();
    lastMinutes = minutes;
    onSubmit({ uses: people, ttlMs: minutes * 60_000 });
  }
</script>

<div class="space-y-3 rounded-lg border border-border p-3 font-mono">
  <div class="space-y-1.5">
    <span id={peopleId} class="block text-xs text-foreground">People who can join</span>
    <div class="flex gap-1" role="group" aria-labelledby={peopleId}>
      {#each PEOPLE_PICKS as n (n)}
        <button
          type="button"
          aria-pressed={people === n}
          onclick={() => {
            people = n;
            otherPeople = null;
          }}
          class="flex-1 cursor-pointer rounded-md border px-2 py-1 text-xs transition-colors {people === n
            ? 'border-primary bg-primary/15 text-primary'
            : 'border-border text-muted-foreground hover:text-foreground'}">{n}</button
        >
      {/each}
      <Input
        type="number"
        inputmode="numeric"
        min="1"
        max={PAIRING_MAX_USES}
        step="1"
        placeholder="Other"
        aria-label="Other number of people, up to {PAIRING_MAX_USES}"
        bind:value={
          () => otherPeople,
          (v) => {
            otherPeople = v ?? null;
            people = v ?? null;
          }
        }
        onblur={() => {
          if (otherPeople === null) {
            if (people === null) people = 1;
            return;
          }
          people = peopleCount();
          otherPeople = isPick(people) ? null : people;
        }}
        class="h-auto w-18 shrink-0 px-2 py-1 text-center font-mono text-xs shadow-none md:text-xs {otherPeople !== null
          ? 'border-primary bg-primary/15 text-primary dark:bg-primary/15'
          : 'border-border bg-transparent dark:bg-transparent'}"
      />
    </div>
  </div>
  <div class="space-y-1.5">
    <span class="block text-xs text-foreground">Valid for</span>
    <div class="flex gap-1" role="group" aria-label="Valid for">
      {#each MINUTE_PICKS as m (m)}
        <button
          type="button"
          aria-pressed={minutes === m}
          onclick={() => (minutes = m)}
          class="flex-1 cursor-pointer rounded-md border px-2 py-1 text-xs transition-colors {minutes === m
            ? 'border-primary bg-primary/15 text-primary'
            : 'border-border text-muted-foreground hover:text-foreground'}">{m} min</button
        >
      {/each}
    </div>
  </div>
  <div class="flex gap-2">
    {#if onBack}
      <Button variant="ghost" class="font-mono cursor-pointer" onclick={onBack}>Back</Button>
    {/if}
    <Button class="flex-1 font-mono cursor-pointer" disabled={busy} onclick={submit}>
      {busy ? "Getting a code..." : "Get code"}
    </Button>
  </div>
</div>
