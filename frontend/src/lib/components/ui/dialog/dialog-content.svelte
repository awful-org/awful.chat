<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";
  import DialogPortal from "./dialog-portal.svelte";
  import XIcon from "@lucide/svelte/icons/x";
  import type { Snippet } from "svelte";
  import * as Dialog from "./index.js";
  import { cn, type WithoutChildrenOrChild } from "$lib/utils.js";
  import Tip from "../tooltip/tip.svelte";
  import type { ComponentProps } from "svelte";

  let {
    ref = $bindable(null),
    class: className,
    portalProps,
    children,
    showCloseButton = true,
    overlayClass,
    closeClass = "top-[25px]",
    ...restProps
  }: WithoutChildrenOrChild<DialogPrimitive.ContentProps> & {
    portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DialogPortal>>;
    children: Snippet;
    showCloseButton?: boolean;
    overlayClass?: string;
    /**
     * Where the close button is, level with the title: 25px for the plain
     * p-6 dialog and its text-lg title. A dialog with a padding or a title
     * size of its own says where. The value places the 16px icon; the 32px
     * hit area around it is pulled back by its negative margins.
     */
    closeClass?: string;
  } = $props();
</script>

<DialogPortal {...portalProps}>
  <Dialog.Overlay class={overlayClass} />
  <DialogPrimitive.Content
    bind:ref
    data-slot="dialog-content"
    class={cn(
      "bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 sm:max-w-lg",
      className
    )}
    {...restProps}
  >
    {@render children?.()}
    {#if showCloseButton}
      <Tip text="Close" ignoreNonKeyboardFocus>
        {#snippet children(tipProps)}
          <DialogPrimitive.Close
            {...tipProps}
            class={cn(
              "absolute inset-e-4 -mt-2 -me-2 size-8 grid place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
              closeClass
            )}
          >
            <XIcon />
            <span class="sr-only">Close</span>
          </DialogPrimitive.Close>
        {/snippet}
      </Tip>
    {/if}
  </DialogPrimitive.Content>
</DialogPortal>
