<script lang="ts">
  import AppIcon from "./AppIcon.svelte";
  import type { Channel } from "./channel.ts";
  import Details from "./Details.svelte";
  import { formatAgo, formatTime } from "./format.ts";
  import Icon from "./Icon.svelte";

  type Entry = Channel["activity"][number] & {
    /** On a page with several channels. */
    readonly channel?: string;
  };

  type Props = { activity: readonly Entry[] };

  const { activity }: Props = $props();

  const describe = ({ action, version }: Entry) => {
    switch (action) {
      case "uploaded":
        return { icon: "upload", text: `Uploaded ${version}` } as const;
      case "live":
        return { icon: "check", text: `Made ${version} live` } as const;
      case "off":
        return { icon: "off", text: "Turned off updates" } as const;
      default:
        return {
          icon: version ? "check" : "off",
          text: version ? `${version} is live` : "Updates are off",
        } as const;
    }
  };
</script>

{#if activity[0]}
  <Details title="Activity" note={formatAgo(activity[0].at)}>
    <ol>
      {#each activity as entry (`${entry.channel} ${entry.at} ${entry.action} ${entry.revision}`)}
        {const { icon, text } = $derived(describe(entry))}
        <li>
          <span class="icon quiet">
            {#if entry.channel}<AppIcon name={entry.channel} />{:else}<Icon name={icon} />{/if}</span
          >
          <span class="text">
            {text}{#if entry.channel}<span class="quiet">{` in ${entry.channel}`}</span>{/if}
          </span>
          <time class="quiet small" datetime={new Date(entry.at).toISOString()} title={formatTime(entry.at)}>
            {formatAgo(entry.at)}
          </time>
          <span class="person quiet small"
            >{entry.person === null
              ? "Changed outside this dashboard"
              : entry.app === null
                ? entry.person
                : `${entry.person}, with ${entry.app}`}</span
          >
        </li>
      {/each}
    </ol>
  </Details>
{/if}

<style>
  li {
    display: grid;
    grid-template-columns: 1.25rem minmax(0, 1fr) auto;
    gap: 0 0.625rem;

    & + & {
      margin-block-start: 0.75rem;
    }
  }

  .icon {
    display: grid;
    grid-row: span 2;
    justify-items: center;
  }

  .text {
    font-weight: 500;
    overflow-wrap: anywhere;

    .quiet {
      font-weight: 400;
    }
  }

  time::first-letter {
    text-transform: uppercase;
  }

  .person {
    grid-column: 2 / -1;
  }
</style>
