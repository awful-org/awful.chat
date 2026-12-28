<script lang="ts">
  import { Check } from "@lucide/svelte";
  import type { Message } from "$lib/transport/transport.svelte";
  import type { HostApi } from "$lib/plugins/api";

  interface Props {
    card: Message;
    cardState: unknown;
    host: HostApi;
  }

  let { card, cardState, host }: Props = $props();

  // $derived, never a plain const: a const captures the prop ONCE at mount,
  // so every vote folded after that - yours included - rendered nowhere
  // until a refresh remounted the card.
  const pollState = $derived(
    cardState as {
      question: string;
      options: string[];
      votes: Map<string, { did: string; name: string; vote: number }>;
    }
  );

  let voting = $state(false);

  async function handleVote(optionIndex: number) {
    if (voting) return;
    voting = true;

    try {
      await host.sendUpdate(card.id, { action: "vote", vote: optionIndex });
    } catch (err) {
      console.error("[poll] failed to vote:", err);
      host.showError("Your vote was not sent. Try again.");
    } finally {
      voting = false;
    }
  }

  /** Who voted for each option, by name: ballots are open. */
  const votersOf = $derived.by(() => {
    const names: string[][] = pollState.options.map(() => []);
    for (const { vote, name } of pollState.votes.values()) names[vote]?.push(name);
    return names;
  });

  const totalVotes = $derived(pollState.votes.size);
  /** The option I voted for, or null. */
  const myVote = $derived(pollState.votes.get(host.selfDid())?.vote ?? null);
  // The command splits on the "?", so the card never carries it.
  const question = $derived(
    pollState.question && !/[?!.]$/.test(pollState.question) ? `${pollState.question}?` : pollState.question
  );
</script>

<!-- w-full: the host frame sets the default card size; the poll fills it. -->
<div class="flex w-full flex-col gap-2">
  <div class="break-words text-sm font-semibold">{question}</div>

  {#if pollState.options.length === 0}
    <div class="text-xs text-muted-foreground">No options configured</div>
  {:else}
    <div class="flex flex-col gap-1.5">
      {#each pollState.options as option, i (i)}
        {@const voters = votersOf[i]}
        {@const percentage = totalVotes > 0 ? (voters.length / totalVotes) * 100 : 0}
        {@const mine = myVote === i}
        <button
          type="button"
          class="relative flex min-h-9 w-full items-center gap-2 overflow-hidden rounded-md bg-muted/50 px-3 py-1.5 text-left text-xs enabled:cursor-pointer enabled:hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          aria-pressed={mine}
          onclick={() => handleVote(i)}
          disabled={voting || mine}
        >
          <span
            class="absolute inset-y-0 left-0 transition-[width] duration-200 motion-reduce:transition-none {mine
              ? 'bg-primary/25'
              : 'bg-foreground/10'}"
            style="width: {percentage}%"
          ></span>
          <span class="relative min-w-0 flex-1 break-words {mine ? 'font-semibold text-primary' : ''}">{option}</span>
          {#if voters.length > 0}
            <span class="relative max-w-[40%] truncate text-muted-foreground" title={voters.join(", ")}
              >{voters.join(", ")}</span
            >
          {/if}
          <!-- Always there, so a vote moves no text. -->
          <span class="relative flex size-3.5 shrink-0 items-center justify-center text-primary">
            {#if mine}<Check class="size-3.5" aria-label="Your vote" />{/if}
          </span>
          <span class="relative w-9 shrink-0 text-right tabular-nums text-muted-foreground"
            >{Math.round(percentage)}%</span
          >
        </button>
      {/each}
    </div>
    <div class="text-xs text-muted-foreground">
      {totalVotes === 0 ? "No votes yet" : `${totalVotes} ${totalVotes === 1 ? "vote" : "votes"}`}
    </div>
  {/if}
</div>
