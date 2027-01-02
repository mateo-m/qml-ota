<script lang="ts">
  import type { Snippet } from "svelte";

  import Problem from "./Problem.svelte";
  import { getSteps } from "./steps.svelte.ts";
  import SubmitLabel from "./SubmitLabel.svelte";

  type Props = {
    id?: string;
    /** The text of the button, and its text while the server works. */
    action: string;
    sending: string;
    tone?: "primary" | "danger";
    /** The change that `send` starts. */
    mutation: { readonly status: "idle" | "pending" | "success" | "error"; readonly error: Error | null };
    send: (values: FormData) => void;
    children?: Snippet;
  };

  const uid = $props.id();
  const { id = uid, action, sending, tone = "primary", mutation, send, children }: Props = $props();

  // After the success the form goes away, and its button must not go back to its first text for the last frames.
  const isSending = $derived(mutation.status === "pending" || mutation.status === "success");

  const steps = getSteps();

  if (steps) {
    steps.submit = {
      get id() {
        return id;
      },
      get label() {
        return action;
      },
      get sending() {
        return sending;
      },
      get tone() {
        return tone;
      },
      get isSending() {
        return isSending;
      },
    };
  }

  const submit = (event: SubmitEvent & { currentTarget: HTMLFormElement }) => {
    event.preventDefault();
    if (!isSending) send(new FormData(event.currentTarget));
  };

  // A field shows its own message, and then the browser does not move the focus to the first one.
  const focusFirst = ({ target, currentTarget }: Event & { currentTarget: HTMLFormElement }) => {
    if (target instanceof HTMLInputElement && target === currentTarget.querySelector("input:invalid")) target.focus();
  };
</script>

<form {id} onsubmit={submit} oninvalidcapture={focusFirst}>
  {@render children?.()}
  {#if mutation.status === "error"}<Problem error={mutation.error} />{/if}
  {#if !steps}
    <button class="button {tone}" aria-disabled={isSending}><SubmitLabel text={action} {sending} {isSending} /></button>
  {/if}
</form>

<style>
  form {
    display: grid;
    gap: 1.25rem;
  }

  .button {
    min-block-size: calc(var(--control) + 0.25rem);
  }
</style>
