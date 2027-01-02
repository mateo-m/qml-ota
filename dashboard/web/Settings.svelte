<script lang="ts">
  import Avatar from "./Avatar.svelte";
  import DeleteOrganization from "./DeleteOrganization.svelte";
  import EditPicture from "./EditPicture.svelte";
  import PageHeader from "./PageHeader.svelte";
  import RenameOrganization from "./RenameOrganization.svelte";
  import type { Membership } from "./session.ts";
  import SettingCard from "./SettingCard.svelte";
  import Sso from "./Sso.svelte";
  import Webhooks from "./Webhooks.svelte";

  type Props = {
    organization: Membership;
    /** The person is a server admin. */
    isAdmin: boolean;
  };

  const { organization, isAdmin }: Props = $props();

  let open = $state<"picture" | "name" | "delete" | null>(null);

  const canEdit = $derived(organization.role.abilities.includes("edit-organization"));
  const close = () => {
    open = null;
  };
</script>

<svelte:head><title>Settings of {organization.name} · Updates</title></svelte:head>

<PageHeader title="Settings" />

<div class="panels">
  <SettingCard title="Organization">
    <div>
      <dt>Picture</dt>
      <dd><Avatar name={organization.name} picture={organization.picture} kind="organization" /></dd>
      {#if canEdit}
        <dd class="actions">
          <button class="button" onclick={() => (open = "picture")}>
            {organization.picture === null ? "Add picture" : "Change picture"}
          </button>
        </dd>
      {/if}
    </div>
    <div>
      <dt>Name</dt>
      <dd translate="no">{organization.name}</dd>
      {#if canEdit}
        <dd class="actions"><button class="button" onclick={() => (open = "name")}>Change name</button></dd>
      {/if}
    </div>
  </SettingCard>

  {#if organization.role.abilities.includes("manage-webhooks")}<Webhooks organization={organization.slug} />{/if}
  {#if organization.role.name === "owner"}<Sso {organization} />{/if}

  {#if isAdmin}
    <SettingCard title="Server">
      <div>
        <dt>Name in <code>CHANNELS</code></dt>
        <dd>
          <code translate="no">{organization.slug}</code>
          <p class="quiet">
            To add a channel, give it <code translate="no">"organization": "{organization.slug}"</code> in the
            <code>CHANNELS</code> setting of the server.
          </p>
        </dd>
      </div>
      <div>
        <dt>Delete</dt>
        {#if organization.channels.length === 0}
          <dd class="quiet">The roles, the invitations and the log go away too.</dd>
          <dd class="actions">
            <button class="button" onclick={() => (open = "delete")}>Delete organization</button>
          </dd>
        {:else}
          <dd class="quiet">
            First take its channels out of the <code>CHANNELS</code> setting, and start the server again.
          </dd>
        {/if}
      </div>
    </SettingCard>
  {/if}
</div>

{#if open === "picture"}
  <EditPicture
    owner={{ kind: "organization", slug: organization.slug }}
    name={organization.name}
    picture={organization.picture}
    onclose={close}
  />
{:else if open === "name"}
  <RenameOrganization {organization} onclose={close} />
{:else if open === "delete"}
  <DeleteOrganization {organization} onclose={close} />
{/if}
