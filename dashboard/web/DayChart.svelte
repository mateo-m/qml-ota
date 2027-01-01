<script lang="ts">
  import { formatDay, formatNumber, formatShare } from "./format.ts";
  import Morph from "./Morph.svelte";

  type Props = {
    /** Oldest first. */
    days: readonly {
      readonly day: string;
      /** The devices that opened a version that is live now. */
      readonly live: number;
      readonly other: number;
      readonly failed: number;
    }[];
    /** Without a live version no part of a bar is green. */
    hasLive: boolean;
  };

  const { days, hasLive }: Props = $props();

  /** The day under the pointer, or the one that the keyboard chose. */
  let chosen = $state<number | null>(null);

  const today = $derived(days.length - 1);
  const place = $derived(chosen ?? today);
  const most = $derived(Math.max(1, ...days.map(({ live, other }) => live + other)));
  const shown = $derived(days[place] ?? { day: "", live: 0, other: 0, failed: 0 });
  const opened = $derived(shown.live + shown.other);

  const point = ({ currentTarget, clientX }: PointerEvent & { currentTarget: HTMLElement }) => {
    const { left, width } = currentTarget.getBoundingClientRect();

    chosen = Math.min(today, Math.max(0, Math.floor(((clientX - left) / width) * days.length)));
  };
</script>

<div class="chart">
  <div>
    <p class="quiet"><Morph text={place === today ? "Devices today" : `Devices on ${formatDay(shown.day)}`} /></p>
    <p class="figure"><Morph text={formatNumber(opened)} /></p>
    {#if hasLive}
      <p class="share quiet">
        <Morph text={opened > 0 ? `${formatShare(shown.live / opened)} on the live version` : "No device yet"} />
      </p>
    {/if}
  </div>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="plot"
    onpointerdown={point}
    onpointermove={point}
    onpointerleave={({ pointerType }) => {
      if (pointerType === "mouse") chosen = null;
    }}
  >
    <input
      type="range"
      aria-label="Devices per day"
      min="0"
      max={today}
      value={place}
      aria-valuetext="{formatDay(shown.day)}: {formatNumber(opened)} opened, {formatNumber(shown.failed)} failed"
      oninput={({ currentTarget }) => (chosen = currentTarget.valueAsNumber)}
    />
    <ol aria-hidden="true">
      {#each days as { day, live, other }, index (day)}
        <li class={{ shown: index === place }}>
          {#if live > 0}<span class="bar live" style:block-size="{(live / most) * 100}%"></span>{/if}
          {#if other > 0}<span class="bar" style:block-size="{(other / most) * 100}%"></span>{/if}
        </li>
      {/each}
    </ol>
    <p class="ends quiet small" aria-hidden="true"><span>{formatDay(days[0]?.day ?? "")}</span><span>Today</span></p>
  </div>
</div>

<style>
  .chart {
    display: grid;
    gap: 1.25rem 2.5rem;
  }

  .figure {
    font-size: var(--size-figure);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1.2;
    letter-spacing: -0.02em;
  }

  .share {
    display: flex;
    align-items: center;
    gap: 0.5rem;

    &::before {
      content: "";
      flex: none;
      inline-size: 0.5rem;
      block-size: 0.5rem;
      border-radius: 50%;
      background: var(--live);
      forced-color-adjust: none;
    }
  }

  /* A finger that moves sideways reads the days, and one that moves up or down scrolls the page. */
  .plot {
    position: relative;
    border-radius: var(--radius-small);
    cursor: default;
    touch-action: pan-y;
    user-select: none;

    &:has(:focus-visible) {
      outline: 2px solid var(--primary);
      outline-offset: 4px;
    }
  }

  input {
    position: absolute;
    inset: 0;
    opacity: 0;
    pointer-events: none;
  }

  ol {
    display: grid;
    grid-auto-columns: minmax(0, 1fr);
    grid-auto-flow: column;
    block-size: 7rem;
  }

  li {
    display: flex;
    flex-direction: column-reverse;
    align-items: center;
    gap: 2px;
  }

  /* Only the day that the number tells about has its full color. */
  .bar {
    --tone: var(--other);

    position: relative;
    inline-size: min(2rem, 70%);
    min-block-size: 2px;
    background-color: color-mix(in oklab, var(--tone), var(--surface) 50%);
    mix-blend-mode: var(--blend);
    forced-color-adjust: none;
    transition: background-color 160ms ease;

    /* A gradient cannot change into a color, so it fades in over it. */
    &::after {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: inherit;
      background: linear-gradient(in oklab, var(--light), transparent);
      opacity: 0;
      transition: opacity 160ms ease;
    }

    &.live {
      --tone: var(--live);
    }

    &:last-child {
      border-start-start-radius: var(--radius-bar);
      border-start-end-radius: var(--radius-bar);
    }

    .shown > & {
      background-color: var(--tone);

      &::after {
        opacity: 1;
      }
    }
  }

  .ends {
    display: flex;
    justify-content: space-between;
    margin-block-start: 0.5rem;
  }

  @container (inline-size >= 40rem) {
    .chart {
      grid-template-columns: 14rem minmax(0, 1fr);
      align-items: center;
    }
  }
</style>
