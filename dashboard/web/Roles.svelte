<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { flip } from "svelte/animate";

  import { canGive } from "../shared/permissions.ts";
  import { describeRole } from "./abilities.ts";
  import EditRole from "./EditRole.svelte";
  import Failed from "./Failed.svelte";
  import { formatPeople, getRoleName } from "./format.ts";
  import { arrive, getReflow, leave } from "./motion.ts";
  import PageHeader from "./PageHeader.svelte";
  import { type ListedRole, type Organization, peopleQuery } from "./people.ts";
  import { getPlace } from "./place.svelte.ts";
  import Skeleton from "./Skeleton.svelte";
  import HiddenHeader from "./HiddenHeader.svelte";

  type Props = { organization: Organization };

  const { organization }: Props = $props();

  let open = $state.raw<ListedRole | "new" | null>(null);

  const people = createQuery(() => peopleQuery(organization));

  const viewer = $derived(people.data?.role);
  const canManage = $derived(viewer?.abilities.includes("manage-roles") ?? false);
</script>

<svelte:head><title>Roles in {organization.name} · Updates</title></svelte:head>

<PageHeader title="Roles" parents={[{ name: "People", href: getPlace(organization.slug, { page: "people" }) }]}>
  {#if canManage}<button class="button primary" onclick={() => (open = "new")}>Create role</button>{/if}
</PageHeader>

{#if people.status === "pending"}
  <Skeleton label="Loading the roles in {organization.name}" cards={[14]} />
{:else if people.data === undefined}
  <Failed query={people} />
{:else}
  {const { roles, members } = $derived(people.data)}
  <div class="panels">
    <section class="card rows" aria-label="Roles">
      <table>
        <HiddenHeader columns={["Role", "People"]} />
        <tbody>
          {#each roles as role (role.name)}
            <tr animate:flip={getReflow()} in:arrive out:leave>
              <td>
                {#if role.id !== null && viewer && canManage && canGive(viewer, role)}
                  <button class="open" aria-haspopup="dialog" onclick={() => (open = role)}>{role.name}</button>
                {:else}
                  <span class="name">{getRoleName(role.name)}</span>
                {/if}
                <div class="quiet small">{describeRole(role)}</div>
              </td>
              <td class="count quiet">{formatPeople(members.filter((member) => member.role === role.name).length)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>
  </div>

  {#if open && viewer}
    <EditRole {organization} {viewer} role={open === "new" ? null : open} onclose={() => (open = null)} />
  {/if}
{/if}

<style>
  .name {
    font-weight: 500;
  }

  .count {
    text-align: end;
    white-space: nowrap;
  }
</style>
