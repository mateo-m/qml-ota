<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { flip } from "svelte/animate";

  import Avatar from "./Avatar.svelte";
  import CreateOrganization from "./CreateOrganization.svelte";
  import Failed from "./Failed.svelte";
  import { formatChannels, formatPeople } from "./format.ts";
  import { arrive, getReflow, leave } from "./motion.ts";
  import { organizationsQuery } from "./organizations.ts";
  import PageHeader from "./PageHeader.svelte";
  import { getPlace } from "./place.svelte.ts";
  import Skeleton from "./Skeleton.svelte";
  import HiddenHeader from "./HiddenHeader.svelte";

  type Props = {
    /** The organization that the links stay in. */
    organization: string;
  };

  const { organization }: Props = $props();

  let isCreating = $state(false);

  const organizations = createQuery(() => organizationsQuery);
</script>

<svelte:head><title>Organizations · Updates</title></svelte:head>

<PageHeader title="Organizations">
  <a class="button" href={getPlace(organization, { page: "server-log" })}>Log</a>
  {#if organizations.data}
    <button class="button primary" onclick={() => (isCreating = true)}
      ><span>Create <span class="long">organization</span></span></button
    >
  {/if}
</PageHeader>

{#if organizations.status === "pending"}
  <Skeleton label="Loading the organizations" cards={[14]} />
{:else if organizations.data === undefined}
  <Failed query={organizations} />
{:else}
  <div class="panels">
    <section class="card rows" aria-label="Organizations">
      <table>
        <HiddenHeader columns={["Organization", "People"]} />
        <tbody>
          {#each organizations.data as { id, slug, name, picture, people, channels } (id)}
            <tr animate:flip={getReflow()} in:arrive out:leave>
              <td>
                <div class="organization">
                  <Avatar {name} {picture} kind="organization" />
                  <div>
                    <a class="open" href={getPlace(slug, { page: "settings" })} translate="no">{name}</a>
                    <div class="quiet small">{formatChannels(channels)}</div>
                  </div>
                </div>
              </td>
              <td class="count quiet">{formatPeople(people)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>
  </div>
{/if}

{#if isCreating}<CreateOrganization onclose={() => (isCreating = false)} />{/if}

<style>
  .organization {
    display: flex;
    align-items: center;
    gap: 0.625rem;
  }

  .count {
    text-align: end;
    white-space: nowrap;
  }

  td {
    overflow-wrap: anywhere;
  }

  @media (width < 30rem) {
    .long {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      clip-path: inset(50%);
      overflow: clip;
    }
  }
</style>
