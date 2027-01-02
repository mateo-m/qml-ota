<!-- An organization that the person is in, and that opens only through its provider. -->
<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Centered from "./Centered.svelte";
  import Form from "./Form.svelte";
  import { getPlace } from "./place.svelte.ts";
  import SignOut from "./SignOut.svelte";
  import { startSsoMutation } from "./sso.ts";

  type Props = {
    slug: string;
    name: string;
    /** One that is open now. */
    other: { readonly slug: string; readonly name: string } | undefined;
  };

  const { slug, name, other }: Props = $props();

  const start = createMutation(() => startSsoMutation);
</script>

<Centered title="Sign in to {name}">
  <Form
    action="Continue"
    sending="Opening your provider"
    mutation={start}
    send={() => start.mutate({ organization: slug })}
  >
    <p>{name} opens only with single sign-on.</p>
  </Form>
  {#if other}
    <a class="button" href={getPlace(other.slug)}>Open {other.name}</a>
  {:else}
    <SignOut />
  {/if}
</Centered>
