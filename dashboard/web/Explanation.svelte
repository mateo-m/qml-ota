<script lang="ts">
  import type { DeviceExplanation } from "./channel.ts";
  import Icon from "./Icon.svelte";

  type Props = { explanation: DeviceExplanation };

  const { explanation }: Props = $props();
</script>

<ul class="causes">
  {#each explanation.causes as { code, kind, reason, evidence, nextStep } (code)}
    <li class={kind}>
      <Icon name={kind === "problem" ? "warning" : "check"} />
      <div>
        <p class="reason">{reason}.</p>
        {#if evidence}<p class="quiet small evidence">{evidence}</p>{/if}
        {#if nextStep}<p>{nextStep}</p>{/if}
        <p class="quiet small">{kind === "problem" ? "Problem" : "Reason"}: <code translate="no">{code}</code></p>
      </div>
    </li>
  {/each}
</ul>
<section class="quiet small" aria-labelledby="not-checked">
  <h3 id="not-checked">Not checked</h3>
  <ul>
    {#each explanation.notChecked as missing (missing)}<li>{missing}</li>{/each}
  </ul>
</section>

<style>
  .causes {
    display: grid;
    gap: 1rem;
  }

  .causes > li {
    display: flex;
    gap: 0.625rem;

    > div {
      display: grid;
      flex: 1;
      gap: 0.25rem;
      min-inline-size: 0;
    }
  }

  .problem > :global(svg) {
    color: var(--warning);
  }

  .expected > :global(svg) {
    color: var(--good);
  }

  .reason {
    font-weight: 500;

    &::first-letter {
      text-transform: uppercase;
    }
  }

  /* A list of files has one line for each file. */
  .evidence {
    white-space: pre-line;
    overflow-wrap: anywhere;
  }

  section {
    display: grid;
    gap: 0.25rem;
    padding-block-start: 1rem;
    border-block-start: 1px solid var(--line);

    ul {
      display: grid;
      gap: 0.25rem;
    }
  }

  h3 {
    margin: 0;
    font-size: var(--size-body);
    font-weight: 500;
  }
</style>
