/**
 * One look for an item of the small action menus: a message's, a person's
 * in the chat and in the member list. They had drifted to three sizes of
 * text, icon and row, so the same action looked different by where it was
 * opened from.
 */
export const MENU_ITEM =
  "flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted [&_svg]:size-4 [&_svg]:shrink-0";

/** The panel the items sit in. */
export const MENU_PANEL = "rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-xl";
