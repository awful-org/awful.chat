<script lang="ts">
  /**
   * Three small dots that swell and brighten in turn: someone is writing.
   * Decorative - the words beside them say who, and the view's live region
   * tells a screen reader - so hidden from assistive tech. Still under
   * prefers-reduced-motion. The colour is the text colour around them.
   */
</script>

<span class="typing-dots" aria-hidden="true">
  <span></span>
  <span></span>
  <span></span>
</span>

<style>
  .typing-dots {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    gap: 2px;
  }

  .typing-dots > span {
    width: 4px;
    height: 4px;
    border-radius: 9999px;
    background-color: currentColor;
    opacity: 0.4;
    transform: scale(0.75);
    animation: typing-dot 1.4s ease-in-out infinite;
  }

  .typing-dots > span:nth-child(2) {
    animation-delay: 0.2s;
  }

  .typing-dots > span:nth-child(3) {
    animation-delay: 0.4s;
  }

  /* A wave: each dot swells and brightens, then settles, one after another. */
  @keyframes typing-dot {
    0%,
    60%,
    100% {
      opacity: 0.4;
      transform: scale(0.75);
    }
    30% {
      opacity: 1;
      transform: scale(1);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .typing-dots > span {
      animation: none;
      opacity: 0.7;
      transform: none;
    }
  }
</style>
