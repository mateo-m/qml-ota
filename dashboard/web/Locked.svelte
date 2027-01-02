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
    /** One that is open now, or the other ones that open only through their provider. */
    others: readonly { readonly slug: string; readonly name: string }[];
    isOpenElsewhere: boolean;
  };

  const { slug, name, others, isOpenElsewhere }: Props = $props();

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
  {#each others as other (other.slug)}
    <a class="button" href={getPlace(other.slug)}>Open {other.name}</a>
  {/each}
  {#if !isOpenElsewhere}
    <a class="button" href={getPlace(slug, { page: "account" })}>Account and sign-in</a>
    <SignOut />
  {/if}
</Centered>
