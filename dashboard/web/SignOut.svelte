<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Problem from "./Problem.svelte";
  import { signOutMutation } from "./session.ts";

  const signOut = createMutation(() => signOutMutation);
</script>

<button
  class="button"
  type="button"
  aria-disabled={signOut.status === "pending"}
  onclick={() => signOut.status === "pending" || signOut.mutate()}
>
  Sign out
</button>
{#if signOut.status === "error"}<Problem error={signOut.error} />{/if}
