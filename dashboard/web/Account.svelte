<script lang="ts">
  import { useQueryClient } from "@tanstack/svelte-query";
  import type { ComponentProps } from "svelte";

  import Apps from "./Apps.svelte";
  import Avatar from "./Avatar.svelte";
  import ChangePassword from "./ChangePassword.svelte";
  import EditPicture from "./EditPicture.svelte";
  import { accountLogQuery } from "./log.ts";
  import NewBackupCodes from "./NewBackupCodes.svelte";
  import PageHeader from "./PageHeader.svelte";
  import Passkeys from "./Passkeys.svelte";
  import { getPlace } from "./place.svelte.ts";
  import type { User } from "./session.ts";
  import Sessions from "./Sessions.svelte";
  import SettingCard from "./SettingCard.svelte";
  import TurnOffTwoSteps from "./TurnOffTwoSteps.svelte";
  import TurnOnTwoSteps from "./TurnOnTwoSteps.svelte";

  type Props = {
    /** The organization that the links stay in. */
    organization: string;
    parents?: NonNullable<ComponentProps<typeof PageHeader>["parents"]>;
    user: User;
  };

  const { user, organization, parents = [] }: Props = $props();

  let open = $state<"picture" | "password" | "turn-on" | "turn-off" | "codes" | null>(null);

  const client = useQueryClient();

  const prepare = () => client.prefetchInfiniteQuery(accountLogQuery);
  const close = () => {
    open = null;
  };
</script>

<svelte:head><title>Account · Updates</title></svelte:head>

<PageHeader title="Account" {parents}>
  <a class="button" href={getPlace(organization, { page: "security" })} onpointerenter={prepare} onfocus={prepare}>
    Security log
  </a>
</PageHeader>

<div class="panels">
  <SettingCard title="Profile">
    <div>
      <dt>Picture</dt>
      <dd><Avatar name={user.name} picture={user.picture} /></dd>
      <dd class="actions">
        <button class="button" onclick={() => (open = "picture")}>
          {user.picture === null ? "Add picture" : "Change picture"}
        </button>
      </dd>
    </div>
    <div>
      <dt>Name</dt>
      <dd>{user.name}</dd>
    </div>
    <div>
      <dt>Email</dt>
      <dd>{user.email}</dd>
    </div>
  </SettingCard>

  {#if user.impersonator}
    <section class="card" aria-labelledby="sign-in">
      <h2 id="sign-in">Sign-in</h2>
      <p class="quiet">Only {user.name} can change the password, two-step sign-in, passkeys, apps and sessions.</p>
    </section>
  {:else if user.ssoOrganizationId !== null}
    <section class="card" aria-labelledby="sign-in">
      <h2 id="sign-in">Sign-in</h2>
      <p class="quiet">
        You came in with single sign-on. To change your password, two-step sign-in or passkeys, sign in the way you did
        before. If you have no password or passkey, ask a server admin for a password link.
      </p>
    </section>
    <Sessions isSso={true} />
    <Apps />
  {:else}
    <SettingCard title="Sign-in">
      <div>
        <dt>Password</dt>
        <dd class="quiet">A change signs out your other browsers.</dd>
        <dd class="actions"><button class="button" onclick={() => (open = "password")}>Change password</button></dd>
      </div>
      <div>
        <dt>Two-step sign-in</dt>
        <dd>
          <span class={["badge", { good: user.hasTwoSteps }]}>{user.hasTwoSteps ? "On" : "Off"}</span>
          <p class="quiet">
            {user.hasTwoSteps
              ? "After your password, you enter a code from your authenticator app."
              : "Ask for a code from an authenticator app after your password."}
          </p>
        </dd>
        <dd class="actions">
          {#if user.hasTwoSteps}
            <button class="button" onclick={() => (open = "codes")}>Get new backup codes</button>
            <button class="button" onclick={() => (open = "turn-off")}>Turn off</button>
          {:else}
            <button class="button" onclick={() => (open = "turn-on")}>Turn on</button>
          {/if}
        </dd>
      </div>
    </SettingCard>

    <Passkeys />
    <Sessions isSso={false} />
    <Apps />
  {/if}
</div>

{#if open === "picture"}
  <EditPicture owner={{ kind: "person" }} name={user.name} picture={user.picture} onclose={close} />
{:else if open === "password"}
  <ChangePassword onclose={close} />
{:else if open === "turn-on"}
  <TurnOnTwoSteps onclose={close} />
{:else if open === "turn-off"}
  <TurnOffTwoSteps onclose={close} />
{:else if open === "codes"}
  <NewBackupCodes onclose={close} />
{/if}
