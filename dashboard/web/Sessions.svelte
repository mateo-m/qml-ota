<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { flip } from "svelte/animate";

  import { getSessionName, type OpenSession, sessionsQuery } from "./account.ts";
  import EndSession from "./EndSession.svelte";
  import Failed from "./Failed.svelte";
  import { formatAgo } from "./format.ts";
  import HiddenHeader from "./HiddenHeader.svelte";
  import { arrive, getReflow, leave } from "./motion.ts";

  type Props = {
    /** Whether the person came in with single sign-on, and sees only these sessions. */
    isSso: boolean;
  };

  const { isSso }: Props = $props();

  let chosen = $state.raw<OpenSession | "others" | null>(null);

  const sessions = createQuery(() => sessionsQuery);
</script>

<section class="card rows" aria-labelledby="sessions">
  <h2 id="sessions">Sessions</h2>
  <div class="intro">
    <p class="quiet">
      {isSso
        ? "These browsers are signed in to your account with single sign-on. Each one is signed out after 7 days."
        : "These browsers are signed in to your account. Each one is signed out after 7 days."}
    </p>
    {#if sessions.data?.some(({ isCurrent, admin }) => !isCurrent && admin === null)}
      <button class="button" aria-haspopup="dialog" onclick={() => (chosen = "others")}>Sign out all others</button>
    {/if}
  </div>

  {#if sessions.isLoadingError}
    <Failed query={sessions} />
  {:else if sessions.data}
    <table>
      <HiddenHeader columns={["Session"]} />
      <tbody>
        {#each sessions.data as session (session.id)}
          <tr animate:flip={getReflow()} in:arrive out:leave>
            <td>
              {#if session.isCurrent}
                <strong>{getSessionName(session)}</strong> <span class="badge good">This browser</span>
              {:else if session.admin !== null}
                <strong>{getSessionName(session)}</strong>
              {:else}
                <button class="open" aria-haspopup="dialog" onclick={() => (chosen = session)}>
                  {getSessionName(session)}
                </button>
              {/if}
              <div class="quiet small">
                {#if session.admin !== null}
                  Server admin · Opened your account {formatAgo(session.started)}
                {:else}
                  Signed in {formatAgo(session.started)}{session.organization !== null && !isSso
                    ? ` with single sign-on of ${session.organization}`
                    : ""}{session.address === null ? "" : ` · ${session.address}`}
                {/if}
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</section>

{#if chosen}<EndSession session={chosen} onclose={() => (chosen = null)} />{/if}

<style>
  strong {
    font-weight: 500;
  }

  td {
    overflow-wrap: anywhere;
  }
</style>
