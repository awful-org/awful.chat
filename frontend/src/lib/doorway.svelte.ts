/**
 * Set while the unlock screen plays its touch and flash (UnlockIdentity).
 * Unlocking swaps that screen out the moment the identity opens - in
 * App.svelte, AppView and /qc - so each of those also waits for this to
 * clear, and the white fades out onto the app, not onto the unlock screen
 * being torn down.
 */
export const doorway = $state({ closing: false });
