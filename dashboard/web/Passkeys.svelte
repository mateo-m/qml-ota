<script lang="ts">
  import { createMutation, createQuery } from "@tanstack/svelte-query";
  import { flip } from "svelte/animate";

  import { addPasskeyMutation, type Passkey, passkeysQuery } from "./account.ts";
  import { hasPasskeys } from "./auth.ts";
  import EditPasskey from "./EditPasskey.svelte";
  import Failed from "./Failed.svelte";
  import { formatDate } from "./format.ts";
  import Icon from "./Icon.svelte";
  import { arrive, getReflow, leave } from "./motion.ts";
  import Problem from "./Problem.svelte";
  import HiddenHeader from "./HiddenHeader.svelte";

  let chosen = $state.raw<Passkey | null>(null);

  const passkeys = createQuery(() => passkeysQuery);
  const addPasskey = createMutation(() => addPasskeyMutation);
</script>

<section class="card rows" aria-labelledby="passkeys">
  <h2 id="passkeys">Passkeys</h2>
  <div class="intro">
    <p class="quiet">
      {hasPasskeys
        ? "Sign in with your fingerprint, your face or the PIN of your device. You need no password and no code then."
        : "Your browser has passkeys only when this dashboard has an HTTPS address."}
    </p>
    {#if hasPasskeys}
      <button
        class="button"
        aria-disabled={addPasskey.status === "pending"}
        onclick={() => addPasskey.status !== "pending" && addPasskey.mutate()}
      >
        <Icon name="key" />Add a passkey
      </button>
    {/if}
  </div>
  {#if addPasskey.status === "error"}<Problem error={addPasskey.error} />{/if}

  {#if passkeys.isLoadingError}
    <Failed query={passkeys} />
  {:else if passkeys.data && passkeys.data.length > 0}
    <table>
      <HiddenHeader columns={["Passkey"]} />
      <tbody>
        {#each passkeys.data as passkey (passkey.id)}
          <tr animate:flip={getReflow()} in:arrive out:leave>
            <td>
              <button class="open" aria-haspopup="dialog" onclick={() => (chosen = passkey)}>{passkey.name}</button>
              {#if passkey.added !== null}<div class="quiet small">Added {formatDate(passkey.added)}</div>{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</section>

{#if chosen}<EditPasskey passkey={chosen} onclose={() => (chosen = null)} />{/if}

<style>
  .intro {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem 1rem;

    p {
      flex: 1 1 18rem;
    }
  }
</style>
