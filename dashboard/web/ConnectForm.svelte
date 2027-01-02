<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";
  import type { Snippet } from "svelte";

  import { READ, WRITE } from "../../src/access.js";
  import { describeAccess } from "./apps.ts";
  import Centered from "./Centered.svelte";
  import ChoiceField from "./ChoiceField.svelte";
  import Fact from "./Fact.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Problem from "./Problem.svelte";
  import { signOutMutation } from "./session.ts";

  type State = { readonly status: "idle" | "pending" | "success" | "error"; readonly error: Error | null };

  type Props = {
    name: string;
    email: string;
    /** How the person knows that the request is their own. */
    origin: string;
    /** Whether the app asks for more than looking. */
    asksForChanges: boolean;
    connecting: State;
    refusing: State;
    onconnect: (canChange: boolean) => void;
    onrefuse: () => void;
    /** More facts about the request. */
    children: Snippet;
  };

  const { name, email, origin, asksForChanges, connecting, refusing, onconnect, onrefuse, children }: Props = $props();

  const signOut = createMutation(() => signOutMutation);
</script>

<Centered title="Connect {name}?">
  <p>It works with your rights until you disconnect it. {origin}</p>
  <dl>
    <Fact name="Your account">{email}</Fact>
    {@render children()}
  </dl>
  <Form
    action="Connect"
    sending="Connecting"
    mutation={connecting}
    send={(values) => onconnect(asksForChanges && getText(values, "access") === WRITE)}
  >
    {#if asksForChanges}
      <ChoiceField
        label="What it can do"
        name="access"
        value={WRITE}
        choices={[
          {
            value: WRITE,
            name: describeAccess(true),
            hint: "It uploads versions, makes them live and turns off updates, as far as your role can.",
          },
          { value: READ, name: describeAccess(false), hint: "It sees versions, devices and activity." },
        ]}
      />
    {:else}
      <p>It can only look at your channels.</p>
    {/if}
  </Form>
  <button
    class="button"
    type="button"
    aria-disabled={refusing.status === "pending"}
    onclick={() => refusing.status === "pending" || onrefuse()}
  >
    Cancel
  </button>
  {#if refusing.status === "error"}<Problem error={refusing.error} />{/if}
  <button class="text-button small" type="button" onclick={() => signOut.mutate()}>Use another account</button>
  {#if signOut.status === "error"}<Problem error={signOut.error} />{/if}
</Centered>

<style>
  .button {
    min-block-size: calc(var(--control) + 0.25rem);
  }

  .text-button {
    justify-self: center;
    margin-block: -0.5rem;
  }
</style>
