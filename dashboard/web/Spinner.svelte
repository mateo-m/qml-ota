<span class="spinner" aria-hidden="true"></span>

<style>
  .spinner {
    flex: none;
    inline-size: 1em;
    block-size: 1em;
    border: 2px solid color-mix(in oklch, transparent, currentColor 30%);
    border-block-start-color: currentColor;
    border-radius: 50%;
    animation: turn 700ms linear infinite;

    @media (prefers-reduced-motion: reduce) {
      animation-duration: 2s;
    }
  }

  @keyframes turn {
    to {
      rotate: 1turn;
    }
  }
</style>
