<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Avatar from "./Avatar.svelte";
  import Fact from "./Fact.svelte";
  import Form from "./Form.svelte";
  import { formatAgo, formatList } from "./format.ts";
  import Icon from "./Icon.svelte";
  import SendLink from "./SendLink.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";
  import {
    changeUserMutation,
    createPasswordLinkMutation,
    impersonateMutation,
    type ServerUser,
    type UserChange,
  } from "./users.ts";

  type Props = { user: ServerUser; onclose: () => void };

  const { user, onclose }: Props = $props();

  type Choice = UserChange | "impersonate" | "password-link";

  let choice = $state<Choice | null>(null);

  const change = createMutation(() => changeUserMutation(user.id));
  const createLink = createMutation(() => createPasswordLinkMutation(user.id));
  const impersonate = createMutation(() => impersonateMutation(user.id));

  const TEXTS = $derived({
    impersonate: {
      label: `Sign in as ${user.name}`,
      title: `Sign in as ${user.name}?`,
      text: "You see and change what they can, for up to one hour. The logs show that it was you.",
      action: "Sign in",
      sending: "Signing in",
      tone: "primary",
      keep: "Cancel",
    },
    "password-link": {
      label: "Create a password link",
      title: "Create a password link?",
      text: `For when ${user.name} forgot their password. The old password works until they choose a new one.`,
      action: "Create link",
      sending: "Creating link",
      tone: "primary",
      keep: "Cancel",
    },
    "turn-off-two-steps": {
      label: "Turn off two-step sign-in",
      title: "Turn off two-step sign-in?",
      text: `For when ${user.name} lost their phone and their backup codes. They then sign in with their password only.`,
      action: "Turn off",
      sending: "Turning off",
      tone: "danger",
      keep: "Keep two-step sign-in",
    },
    "make-admin": {
      label: "Make server admin",
      title: `Make ${user.name} a server admin?`,
      text: "Server admins open every organization, manage all accounts and can sign in as other people.",
      action: "Make server admin",
      sending: "Saving",
      tone: "primary",
      keep: "Cancel",
    },
    "remove-admin": {
      label: "Remove as server admin",
      title: `Remove ${user.name} as server admin?`,
      text: `${user.name} keeps their account and their roles in their organizations.`,
      action: "Remove as server admin",
      sending: "Saving",
      tone: "danger",
      keep: "Keep server admin",
    },
    block: {
      label: "Block account",
      title: `Block ${user.name}?`,
      text: `${user.name} is signed out everywhere and cannot sign in until you unblock them.`,
      action: "Block account",
      sending: "Blocking account",
      tone: "danger",
      keep: "Cancel",
    },
    unblock: {
      label: "Unblock account",
      title: `Unblock ${user.name}?`,
      text: `${user.name} can sign in again.`,
      action: "Unblock account",
      sending: "Unblocking account",
      tone: "primary",
      keep: "Cancel",
    },
    delete: {
      label: "Delete account",
      title: `Delete the account of ${user.name}?`,
      text: `${user.name} loses access to all organizations at once. What they did stays in the logs. You cannot undo this.`,
      action: "Delete account",
      sending: "Deleting account",
      tone: "danger",
      keep: "Keep account",
    },
  } as const satisfies Record<Choice, unknown>);

  // Nobody gets into the account of a server admin, so the server refuses the first three for them.
  const choices = $derived<Choice[]>([
    ...(user.isAdmin || user.isBlocked ? [] : (["impersonate"] as const)),
    ...(user.isAdmin ? [] : (["password-link"] as const)),
    ...(user.isAdmin || !user.hasTwoSteps ? [] : (["turn-off-two-steps"] as const)),
    user.isAdmin ? "remove-admin" : "make-admin",
    user.isBlocked ? "unblock" : "block",
    "delete",
  ]);
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if createLink.status === "success"}
      <SendLink
        title="Send this link"
        name="Choose a new password"
        link={createLink.data.link}
        note="Anyone with this link can choose the password of {user.email}, so send it only to them. It works once, and for one hour."
        other={{ label: "Done", onclick: close }}
      />
    {:else if choice}
      {const { title, text, action, sending, tone, keep } = $derived(TEXTS[choice])}
      <Step {title} onback={() => (choice = null)} other={{ label: keep, onclick: close }}>
        <p>{text}</p>
        {#if choice === "impersonate"}
          <Form {action} {sending} {tone} mutation={impersonate} send={() => impersonate.mutate()} />
        {:else if choice === "password-link"}
          <Form {action} {sending} {tone} mutation={createLink} send={() => createLink.mutate()} />
        {:else}
          {const chosen = $derived(choice)}
          <Form {action} {sending} {tone} mutation={change} send={() => change.mutate(chosen, { onSuccess: close })} />
        {/if}
      </Step>
    {:else}
      <Step title={user.name}>
        <p class="person quiet"><Avatar name={user.name} picture={user.picture} />{user.email}</p>
        <dl>
          <Fact name="Organizations">{formatList(user.organizations) || "None"}</Fact>
          <Fact name="Two-step sign-in">{user.hasTwoSteps ? "On" : "Off"}</Fact>
          {#if user.signedIn !== null}<Fact name="Last sign-in">{formatAgo(user.signedIn)}</Fact>{/if}
        </dl>
        <ul>
          {#each choices as name (name)}
            <li>
              <button
                class={{ danger: name === "delete" }}
                type="button"
                onclick={() => {
                  change.reset();
                  createLink.reset();
                  impersonate.reset();
                  choice = name;
                }}>{TEXTS[name].label}<Icon name="next" /></button
              >
            </li>
          {/each}
        </ul>
      </Step>
    {/if}
  {/snippet}
</Tray>

<style>
  .person {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    overflow-wrap: anywhere;
  }

  ul {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: clip;
  }

  li + li {
    border-block-start: 1px solid var(--line);
  }

  button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    inline-size: 100%;
    min-block-size: calc(var(--control) + 0.5rem);
    padding: 0.25rem 0.75rem;
    border: 0;
    font-weight: 500;
    text-align: start;
    background: none;
    cursor: pointer;

    &.danger {
      color: var(--critical);
    }

    &:focus-visible {
      outline-offset: -2px;
    }

    &:active {
      background: var(--fill-strong);
    }

    @media (hover: hover) and (pointer: fine) {
      &:hover:not(:active) {
        background: var(--fill);
      }
    }

    > :global(svg) {
      color: var(--text-quiet);
    }
  }
</style>
