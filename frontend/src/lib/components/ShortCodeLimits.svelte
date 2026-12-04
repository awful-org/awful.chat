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
  import { Slider } from "$lib/components/ui/slider";
  import { PAIRING_MAX_USES, pairingLimits } from "$lib/room-security/invitation-pairing";

  interface Props {
    busy?: boolean;
    onSubmit: (limits: { uses: number; ttlMs: number }) => void;
    /** Shown as a Back button when the panel was opened from something else. */
    onBack?: () => void;
  }
  let { busy = false, onSubmit, onBack }: Props = $props();

  let people = $state(lastPeople);
  let minutes = $state(lastMinutes);
  // The lifetimes offered, as the stops of one slider.
  const MINUTE_STOPS = [1, 5, 10, 30];
  const peopleId = $props.id();
  const minutesId = `${peopleId}-minutes`;

  function submit(): void {
    people = lastPeople = pairingLimits({ uses: people }).uses;
    lastMinutes = minutes;
    onSubmit({ uses: people, ttlMs: minutes * 60_000 });
  }
</script>

<div class="space-y-3 rounded-lg border border-border p-3 font-mono">
  <div class="space-y-2">
    <div class="flex items-baseline justify-between text-xs">
      <span id={peopleId} class="text-foreground">People who can join</span>
      <span class="tabular-nums text-primary">{people}</span>
    </div>
    <Slider
      type="single"
      min={1}
      max={PAIRING_MAX_USES}
      step={1}
      bind:value={people}
      aria-labelledby={peopleId}
      class="w-full cursor-pointer"
    />
    <div class="flex justify-between text-[10px] tabular-nums text-muted-foreground" aria-hidden="true">
      <span>1</span>
      <span>{PAIRING_MAX_USES}</span>
    </div>
  </div>
  <div class="space-y-2">
    <div class="flex items-baseline justify-between text-xs">
      <span id={minutesId} class="text-foreground">Valid for</span>
      <span class="tabular-nums text-primary">{minutes} min</span>
    </div>
    <Slider
      type="single"
      min={0}
      max={MINUTE_STOPS.length - 1}
      step={1}
      bind:value={
        () => Math.max(0, MINUTE_STOPS.indexOf(minutes)),
        (i) => (minutes = MINUTE_STOPS[i] ?? minutes)
      }
      aria-labelledby={minutesId}
      aria-valuetext="{minutes} minutes"
      class="w-full cursor-pointer"
    />
    <div class="flex justify-between text-[10px] tabular-nums text-muted-foreground" aria-hidden="true">
      {#each MINUTE_STOPS as m (m)}
        <span class={minutes === m ? "text-foreground" : ""}>{m}</span>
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
