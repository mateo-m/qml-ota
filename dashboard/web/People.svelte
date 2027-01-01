<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { flip } from "svelte/animate";

  import { canGive } from "../shared/permissions.ts";
  import Avatar from "./Avatar.svelte";
  import Failed from "./Failed.svelte";
  import { formatDate, getRoleName } from "./format.ts";
  import Invite from "./Invite.svelte";
  import { arrive, getReflow, leave } from "./motion.ts";
  import OpenInvitation from "./OpenInvitation.svelte";
  import { type Invitation, type Member, type Organization, peopleQuery } from "./people.ts";
  import PageHeader from "./PageHeader.svelte";
  import Person from "./Person.svelte";
  import { getPlace } from "./place.svelte.ts";
  import Skeleton from "./Skeleton.svelte";
  import HiddenHeader from "./HiddenHeader.svelte";

  type Props = { organization: Organization };

  const { organization }: Props = $props();

  type Open =
    | { readonly tray: "invite" }
    | { readonly tray: "person"; readonly member: Member }
    | { readonly tray: "invitation"; readonly invitation: Invitation };

  let open = $state.raw<Open | null>(null);

  const people = createQuery(() => peopleQuery(organization));

  const viewer = $derived(people.data?.role);
  const canInvite = $derived(viewer?.abilities.includes("invite") ?? false);

  const canEdit = (member: Member) => {
    const role = people.data?.roles.find(({ name }) => name === member.role);

    return !member.isYou && viewer?.abilities.includes("manage-people") && role && canGive(viewer, role);
  };
  const close = () => {
    open = null;
  };
</script>

<svelte:head><title>People in {organization.name} · Updates</title></svelte:head>

<PageHeader title="People">
  <a class="button" href={getPlace(organization.slug, { page: "roles" })}>Roles</a>
  {#if canInvite}
    <button class="button primary" onclick={() => (open = { tray: "invite" })}>Invite a person</button>
  {/if}
</PageHeader>

{#if people.status === "pending"}
  <Skeleton label="Loading the people in {organization.name}" cards={[18]} />
{:else if people.data === undefined}
  <Failed query={people} />
{:else}
  {const { members, invitations } = $derived(people.data)}
  <div class="panels">
    {#if members.length === 0}
      <div class="card"><p class="quiet">Nobody is in this organization yet. Invite its first owner.</p></div>
    {:else}
      <section class="card rows" aria-labelledby="members">
        <h2 id="members">Members</h2>
        <table>
          <HiddenHeader columns={["Person", "Role"]} />
          <tbody>
            {#each members as member (member.id)}
              <tr animate:flip={getReflow()} in:arrive out:leave>
                <td>
                  <div class="person">
                    <Avatar name={member.name} picture={member.picture} />
                    <div>
                      {#if canEdit(member)}
                        <button class="open" aria-haspopup="dialog" onclick={() => (open = { tray: "person", member })}
                          >{member.name}</button
                        >
                      {:else}
                        <span class="name">{member.name}</span>{#if member.isYou}<span class="quiet">{" (you)"}</span
                          >{/if}
                      {/if}
                      <div class="quiet small">{member.email}</div>
                    </div>
                  </div>
                </td>
                <td class="role">{getRoleName(member.role)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/if}

    {#if invitations.length > 0}
      <section class="card rows" aria-labelledby="invitations">
        <h2 id="invitations">Open invitations</h2>
        <table>
          <HiddenHeader columns={["Email", "Role"]} />
          <tbody>
            {#each invitations as invitation (invitation.id)}
              <tr animate:flip={getReflow()} in:arrive out:leave>
                <td>
                  {#if canInvite}
                    <button
                      class="open"
                      aria-haspopup="dialog"
                      onclick={() => (open = { tray: "invitation", invitation })}>{invitation.email}</button
                    >
                  {:else}
                    <span class="name">{invitation.email}</span>
                  {/if}
                  <div class="quiet small">Works until {formatDate(invitation.expires)}</div>
                </td>
                <td class="role">{getRoleName(invitation.role)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/if}
  </div>

  {#if open?.tray === "invite"}
    <Invite {organization} people={people.data} onclose={close} />
  {:else if open?.tray === "person"}
    <Person {organization} people={people.data} member={open.member} onclose={close} />
  {:else if open?.tray === "invitation"}
    <OpenInvitation {organization} invitation={open.invitation} onclose={close} />
  {/if}
{/if}

<style>
  .role {
    color: var(--text-quiet);
    text-align: end;

    @media (width >= 30rem) {
      white-space: nowrap;
    }
  }

  .person {
    display: flex;
    align-items: center;
    gap: 0.625rem;
  }

  .name {
    font-weight: 500;
  }

  td {
    overflow-wrap: anywhere;
  }

  td:first-child {
    @media (width < 30rem) {
      inline-size: 70%;
    }
  }
</style>
