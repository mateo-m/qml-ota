<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";

  import ChangeSso from "./ChangeSso.svelte";
  import EditSso from "./EditSso.svelte";
  import { getRoleName } from "./format.ts";
  import Retry from "./Retry.svelte";
  import SettingCard from "./SettingCard.svelte";
  import { ssoQuery } from "./sso.ts";
  import VerifyDomain from "./VerifyDomain.svelte";

  type Props = { organization: { readonly slug: string; readonly name: string } };

  const { organization }: Props = $props();

  let open = $state<"edit" | "verify" | "require" | "allow-all" | "remove" | null>(null);

  const settings = createQuery(() => ssoQuery(organization.slug));
  const connection = $derived(settings.data?.connection);

  const close = () => {
    open = null;
  };
</script>

{#if settings.isLoadingError}
  <section class="card" aria-labelledby="sso">
    <h2 id="sso">Single sign-on</h2>
    <Retry query={settings} />
  </section>
{:else if connection}
  <SettingCard title="Single sign-on">
    <div>
      <dt>Provider</dt>
      <dd>
        <span translate="no">{new URL(connection.issuer).host}</span>
        <p class="quiet">New people join as {getRoleName(connection.role)}.</p>
      </dd>
      <dd class="actions"><button class="button" onclick={() => (open = "edit")}>Change provider</button></dd>
    </div>
    <div>
      <dt>Email domain</dt>
      <dd>
        <span translate="no">{connection.domain}</span>
        <span class={["badge", connection.isProved ? "good" : "critical"]}>
          {connection.isProved ? "Verified" : "Not verified"}
        </span>
        {#if !connection.isProved}
          <p class="quiet">Nobody can use single sign-on before you verify the domain.</p>
        {/if}
      </dd>
      {#if !connection.isProved}
        <dd class="actions"><button class="button" onclick={() => (open = "verify")}>Verify domain</button></dd>
      {/if}
    </div>
    {#if connection.isProved}
      <div>
        <dt>Only allow single sign-on</dt>
        <dd>
          <span class={["badge", { good: connection.isRequired }]}>{connection.isRequired ? "On" : "Off"}</span>
          <p class="quiet">
            {connection.isRequired
              ? "Only owners and server admins can also use a password or a passkey."
              : "Members can also use a password or a passkey."}
          </p>
        </dd>
        <dd class="actions">
          <button class="button" onclick={() => (open = connection.isRequired ? "allow-all" : "require")}>
            {connection.isRequired ? "Turn off" : "Turn on"}
          </button>
        </dd>
      </div>
    {/if}
    <div>
      <dt>Remove</dt>
      <dd class="quiet">People keep their place in the organization.</dd>
      <dd class="actions">
        <button class="button" onclick={() => (open = "remove")}>Remove single sign-on</button>
      </dd>
    </div>
  </SettingCard>
{:else if settings.data}
  <SettingCard title="Single sign-on">
    <div>
      <dt>Provider</dt>
      <dd class="quiet">Let people sign in with their work account, for example at Google, Microsoft or Okta.</dd>
      <dd class="actions"><button class="button" onclick={() => (open = "edit")}>Set up</button></dd>
    </div>
  </SettingCard>
{/if}

{#if open === "edit" && settings.data}
  <EditSso organization={organization.slug} settings={settings.data} onclose={close} />
{:else if open === "verify" && connection}
  <VerifyDomain organization={organization.slug} {connection} onclose={close} />
{:else if open === "require" || open === "allow-all" || open === "remove"}
  <ChangeSso {organization} change={open} onclose={close} />
{/if}

<style>
  .badge {
    margin-inline-start: 0.5rem;

    &:first-child {
      margin-inline-start: 0;
    }
  }
</style>
