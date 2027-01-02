<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { endSessionMutation, getSessionName, type OpenSession } from "./account.ts";
  import Form from "./Form.svelte";
  import { formatTime } from "./format.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { session: OpenSession | "others"; onclose: () => void };

  const { session, onclose }: Props = $props();

  const end = createMutation(() => endSessionMutation(session === "others" ? null : session.id));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step
      title={session === "others" ? "Sign out all other browsers?" : `Sign out ${getSessionName(session)}?`}
      other={{ label: "Keep signed in", onclick: close }}
    >
      {#if session === "others"}
        <p>Only this browser stays signed in. If you do not know one of the others, change your password too.</p>
      {:else if session.admin !== null}
        <p>This server admin opened your account on {formatTime(session.started)}. They can open it again.</p>
      {:else}
        <p>
          It signed in on {formatTime(session.started)}{session.address === null ? "" : ` from ${session.address}`}. If
          you do not know it, change your password too.
        </p>
      {/if}
      <Form
        action="Sign out"
        sending="Signing out"
        tone="danger"
        mutation={end}
        send={() => end.mutate(undefined, { onSuccess: close })}
      />
    </Step>
  {/snippet}
</Tray>
