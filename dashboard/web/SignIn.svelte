<script lang="ts">
  import Centered from "./Centered.svelte";
  import SignInForm from "./SignInForm.svelte";

  type Props = { isNew: boolean };

  const { isNew }: Props = $props();
</script>

{#if isNew}
  <Centered title="Set up the dashboard">
    <p>Open the setup link to create the first account. The server writes this link in its log when it starts.</p>
  </Centered>
{:else}
  <Centered title="Sign in"><SignInForm /></Centered>
{/if}
