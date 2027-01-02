<script lang="ts">
  import type { Membership } from "./session.ts";

  type Props = { organization: Membership; isAdmin: boolean };

  const { organization, isAdmin }: Props = $props();
</script>

<svelte:head><title>{organization.name} · Updates</title></svelte:head>

<div class="card">
  <h1 tabindex="-1">No channels yet</h1>
  <p class="quiet">
    {#if isAdmin}
      Give a channel <code translate="no">"organization": "{organization.slug}"</code> in the
      <code>CHANNELS</code> setting of the server, and start it again.
    {:else}
      A server admin adds the channels of {organization.name}.
    {/if}
  </p>
</div>
