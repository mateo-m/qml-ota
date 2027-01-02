<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Form from "./Form.svelte";
  import { removeSsoMutation, requireSsoMutation } from "./sso.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = {
    organization: { readonly slug: string; readonly name: string };
    change: "require" | "allow-all" | "remove";
    onclose: () => void;
  };

  const { organization, change, onclose }: Props = $props();

  const require = createMutation(() => requireSsoMutation(organization.slug));
  const remove = createMutation(() => removeSsoMutation(organization.slug));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if change === "require"}
      <Step title="Only allow single sign-on?" other={{ label: "Cancel", onclick: close }}>
        <p>
          Members open {organization.name} only after they sign in at your provider. Owners and server admins can always use
          a password or a passkey too.
        </p>
        <Form
          action="Only allow single sign-on"
          sending="Saving"
          mutation={require}
          send={() => require.mutate(true, { onSuccess: close })}
        />
      </Step>
    {:else if change === "allow-all"}
      <Step title="Allow every way to sign in?" other={{ label: "Cancel", onclick: close }}>
        <p>Members can open {organization.name} with a password or a passkey again.</p>
        <Form
          action="Allow every way"
          sending="Saving"
          mutation={require}
          send={() => require.mutate(false, { onSuccess: close })}
        />
      </Step>
    {:else}
      <Step title="Remove single sign-on?" other={{ label: "Keep single sign-on", onclick: close }}>
        <p>
          Everyone who came in with single sign-on is signed out. They stay in {organization.name}, but people without a
          password need a password link from a server admin.
        </p>
        <Form
          action="Remove single sign-on"
          sending="Removing single sign-on"
          tone="danger"
          mutation={remove}
          send={() => remove.mutate(undefined, { onSuccess: close })}
        />
      </Step>
    {/if}
  {/snippet}
</Tray>
