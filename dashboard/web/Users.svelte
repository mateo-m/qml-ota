<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { flip } from "svelte/animate";

  import Avatar from "./Avatar.svelte";
  import Failed from "./Failed.svelte";
  import { arrive, getReflow, leave } from "./motion.ts";
  import PageHeader from "./PageHeader.svelte";
  import { getPlace } from "./place.svelte.ts";
  import Skeleton from "./Skeleton.svelte";
  import User from "./User.svelte";
  import { type ServerUser, usersQuery } from "./users.ts";
  import HiddenHeader from "./HiddenHeader.svelte";

  type Props = {
    /** The organization that the links stay in. */
    organization: string;
  };

  const { organization }: Props = $props();

  let chosen = $state.raw<ServerUser | null>(null);

  const users = createQuery(() => usersQuery);
</script>

<svelte:head><title>Users · Updates</title></svelte:head>

<PageHeader title="Users">
  <a class="button" href={getPlace(organization, { page: "server-log" })}>Log</a>
</PageHeader>

{#if users.status === "pending"}
  <Skeleton label="Loading the users" cards={[18]} />
{:else if users.data === undefined}
  <Failed query={users} />
{:else}
  <div class="panels">
    <section class="card rows" aria-label="Users">
      <table>
        <HiddenHeader columns={["Person", "Status"]} />
        <tbody>
          {#each users.data as user (user.id)}
            <tr animate:flip={getReflow()} in:arrive out:leave>
              <td>
                <div class="person">
                  <Avatar name={user.name} picture={user.picture} />
                  <div>
                    {#if user.isYou}
                      <span class="name">{user.name}</span><span class="quiet">{" (you)"}</span>
                    {:else}
                      <button class="open" aria-haspopup="dialog" onclick={() => (chosen = user)}>{user.name}</button>
                    {/if}
                    <div class="quiet small">{user.email}</div>
                  </div>
                </div>
              </td>
              <td class="status">
                {#if user.isBlocked}
                  <span class="badge critical">Blocked</span>
                {:else if user.isAdmin}
                  <span class="quiet">Server admin</span>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>
  </div>

  {#if chosen}<User user={chosen} onclose={() => (chosen = null)} />{/if}
{/if}

<style>
  .person {
    display: flex;
    align-items: center;
    gap: 0.625rem;
  }

  .name {
    font-weight: 500;
  }

  .status {
    text-align: end;
    white-space: nowrap;
  }

  td {
    overflow-wrap: anywhere;
  }
</style>
