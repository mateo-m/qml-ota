<script lang="ts">
  import { describeEntry, describePerson } from "./entries.ts";
  import Failed from "./Failed.svelte";
  import { formatClock, formatLogDay } from "./format.ts";
  import Icon from "./Icon.svelte";
  import type { Entry } from "./log.ts";
  import LogEntry from "./LogEntry.svelte";
  import Problem from "./Problem.svelte";
  import Skeleton from "./Skeleton.svelte";
  import Spinner from "./Spinner.svelte";

  type Props = {
    query: {
      readonly data: { readonly pages: readonly { readonly entries: readonly Entry[] }[] } | undefined;
      readonly error: Error | null;
      readonly isFetching: boolean;
      readonly isFetchingNextPage: boolean;
      readonly isFetchNextPageError: boolean;
      readonly hasNextPage: boolean;
      readonly refetch: () => unknown;
      readonly fetchNextPage: () => unknown;
    };
    /** The address of the person whose log it is. Their name would stand in nearly every row, so the browser stands there. */
    owner?: string;
    empty: string;
  };

  const { query, owner, empty }: Props = $props();

  let chosen = $state.raw<Entry | null>(null);

  const describeSource = (entry: Entry) =>
    owner === undefined || (entry.email !== null && entry.email !== owner)
      ? describePerson(entry)
      : [entry.browser, entry.address].filter((detail) => detail !== null).join(" · ") || describePerson(entry);

  const days = $derived(
    Object.entries(
      Object.groupBy(query.data?.pages.flatMap(({ entries }) => entries) ?? [], ({ at }) => formatLogDay(at)),
    ),
  );
</script>

{#if query.data}
  <div class="panels">
    {#each days as [day, entries = []] (day)}
      <section class="card rows" aria-labelledby={`day-${entries[0]?.id}`}>
        <h2 id={`day-${entries[0]?.id}`}>{day}</h2>
        <ol>
          {#each entries as entry (entry.id)}
            <li>
              <div>
                <button class="open" aria-haspopup="dialog" onclick={() => (chosen = entry)}>
                  {#if entry.action === "sign-in-failed"}<span class="bad"><Icon name="warning" /></span>{/if}
                  {describeEntry(entry)}
                </button>
                <p class="quiet small">{describeSource(entry)}</p>
              </div>
              <time class="quiet small" datetime={new Date(entry.at).toISOString()}>{formatClock(entry.at)}</time>
            </li>
          {/each}
        </ol>
      </section>
    {:else}
      <div class="card"><p class="quiet">{empty}</p></div>
    {/each}
    {#if query.isFetchNextPageError}<Problem error={query.error} />{/if}
    {#if query.hasNextPage}
      <button class="button" aria-disabled={query.isFetchingNextPage} onclick={() => query.fetchNextPage()}>
        {#if query.isFetchingNextPage}<Spinner />{/if}Show older entries
      </button>
    {/if}
  </div>
{:else if query.error}
  <Failed {query} />
{:else}
  <Skeleton label="Loading the log" cards={[18]} />
{/if}

{#if chosen}<LogEntry entry={chosen} onclose={() => (chosen = null)} />{/if}

<style>
  li {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 1rem;
    padding-block: 0.625rem;

    & + & {
      border-block-start: 1px solid var(--line);
    }
  }

  time {
    font-variant-numeric: tabular-nums;
  }

  .open {
    text-align: start;
  }
</style>
