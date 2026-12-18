<script lang="ts">
  import { Phone } from "@lucide/svelte";
  import { Dialog } from "bits-ui";
  import GifImage from "./GifImage.svelte";

  let { name, avatarUrl, inCall, onDismiss, onAnswer }: {
    name: string;
    avatarUrl?: string | null;
    inCall: boolean;
    onDismiss: () => void;
    onAnswer: () => void;
  } = $props();
  let title = $state<HTMLElement | null>(null);
</script>

<Dialog.Root open={true} onOpenChange={(open) => { if (!open) onDismiss(); }}>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
    <Dialog.Content
      onOpenAutoFocus={(event) => {
        // Enter while typing in another chat shouldn't dismiss the call.
        event.preventDefault();
        title?.focus({ preventScroll: true });
      }}
      class="fixed top-1/2 left-1/2 z-50 max-h-[94dvh] w-[min(90vw,21rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border bg-card px-5 pt-12 pb-7 text-center text-card-foreground shadow-2xl"
    >
      <div class="portrait relative mx-auto size-24" aria-hidden="true">
        <div class="grid size-full place-items-center overflow-hidden rounded-full bg-muted font-mono text-4xl font-semibold ring-2 ring-foreground/10">
          {#if avatarUrl}
            <GifImage src={avatarUrl} alt="" class="size-full object-cover" animate={false} />
          {:else}
            {Array.from(name.trim())[0]?.toUpperCase() || "?"}
          {/if}
        </div>
      </div>
      <Dialog.Title bind:ref={title} tabindex={-1} class="mt-8 truncate font-mono text-2xl font-semibold outline-none" title={name}>
        {name}
      </Dialog.Title>
      <Dialog.Description class="mt-1 text-sm text-muted-foreground">
        Incoming voice call
        {#if inCall}
          <span class="mt-2 block text-balance">Answering ends your current call.</span>
        {/if}
      </Dialog.Description>
      <div class="mx-auto mt-7 grid max-w-64 grid-cols-2 gap-4">
        <button type="button" onclick={onDismiss}>
          <span class="bg-linear-to-br from-red-500 to-red-600 text-white"><Phone class="rotate-135" aria-hidden="true" /></span>
          Dismiss
        </button>
        <button type="button" onclick={onAnswer}>
          <span class="bg-primary text-primary-foreground"><Phone aria-hidden="true" /></span>
          {inCall ? "Leave & answer" : "Answer"}
        </button>
      </div>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

<style>
  .portrait::before, .portrait::after {
    content: "";
    position: absolute;
    inset: -12px;
    border-radius: 50%;
    border: 1px solid var(--primary);
    opacity: .35;
    pointer-events: none;
  }
  .portrait::after { inset: -24px; opacity: .15; }
  button {
    display: grid;
    justify-items: center;
    gap: .5rem;
    cursor: pointer;
    font-size: .875rem;
    font-weight: 500;
    outline: none;
  }
  button span {
    display: grid;
    place-items: center;
    width: 3.5rem;
    height: 3.5rem;
    border-radius: 50%;
    transition: transform 150ms ease, filter 150ms ease;
  }
  button:focus-visible span { outline: 2px solid var(--foreground); outline-offset: 4px; }
  @media (hover: hover) {
    button:hover span { filter: brightness(1.1); }
  }
  @media (prefers-reduced-motion: no-preference) {
    .portrait::before, .portrait::after {
      inset: 0;
      animation: ring 2.4s ease-out infinite;
    }
    .portrait::after { animation-delay: -1.2s; }
    @keyframes ring {
      from { transform: scale(1); opacity: .65; }
      to { transform: scale(1.65); opacity: 0; }
    }
    button:active span { transform: scale(.96); }
  }
</style>
