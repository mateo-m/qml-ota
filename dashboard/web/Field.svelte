<script lang="ts">
  import type { HTMLInputAttributes } from "svelte/elements";

  import Icon from "./Icon.svelte";

  type Props = Omit<HTMLInputAttributes, "value"> & {
    label: string;
    value?: string | undefined;
    hint?: string;
    /** What to do when the value is empty or wrong. */
    problem: string;
  };

  const { label, hint, problem, type = "text", value, oninput, ...input }: Props = $props();
  const id = $props.id();

  let isWrong = $state(false);
  let isShown = $state(false);

  const note = $derived(isWrong ? problem : hint);
</script>

<div class="field">
  <label for={id}>{label}</label>
  <div class="box">
    <input
      {id}
      required
      type={isShown ? "text" : type}
      spellcheck={type === "text" ? undefined : false}
      autocapitalize={type === "text" ? undefined : "none"}
      aria-invalid={isWrong || undefined}
      aria-describedby={note ? `${id}-note` : undefined}
      pattern={type === "text" ? String.raw`.*\S.*` : undefined}
      {...input}
      defaultValue={value}
      oninvalid={(event) => {
        event.preventDefault();
        isWrong = true;
      }}
      oninput={(event) => {
        if (event.currentTarget.validity.valid) isWrong = false;
        oninput?.(event);
      }}
      onblur={({ currentTarget }) => {
        // Without a hint the message would move the button that the person presses.
        if (hint && currentTarget.value) isWrong = !currentTarget.validity.valid;
      }}
    />
    {#if type === "password"}
      <button
        type="button"
        aria-label={isShown ? "Hide password" : "Show password"}
        aria-controls={id}
        onclick={() => (isShown = !isShown)}
      >
        <Icon name={isShown ? "hide" : "show"} />
      </button>
    {/if}
  </div>
  {#if note}<p id="{id}-note" class={["small", isWrong ? "wrong" : "quiet"]} aria-live="polite">{note}</p>{/if}
</div>

<style>
  .field {
    display: grid;
    gap: 0.375rem;
  }

  label {
    font-weight: 500;
  }

  .box {
    position: relative;
  }

  input {
    inline-size: 100%;
    min-block-size: calc(var(--control) + 0.25rem);
    padding: 0.375rem 0.75rem;
    border: 1px solid var(--edge-field);
    border-radius: var(--radius);
    background: var(--surface);

    /* Safari on iOS zooms in on a field with smaller text. */
    @media (pointer: coarse) {
      font-size: max(16px, var(--size-heading));
    }

    &[type="password"],
    &:has(+ button) {
      padding-inline-end: 2.75rem;
    }

    &:read-only {
      color: var(--text-quiet);
      background: var(--fill);
    }

    &:focus-visible {
      outline-offset: -1px;
    }

    &[aria-invalid] {
      border-color: var(--critical);
      outline-color: var(--critical);
    }
  }

  button {
    position: absolute;
    inset-block: 0;
    inset-inline-end: 0;
    display: grid;
    place-items: center;
    inline-size: 2.75rem;
    padding: 0;
    border: 0;
    border-radius: var(--radius);
    color: var(--text-quiet);
    background: none;
    cursor: pointer;

    @media (hover: hover) and (pointer: fine) {
      &:hover {
        color: var(--text);
      }
    }

    &:active {
      color: var(--text);
    }

    &:focus-visible {
      outline-offset: -4px;
    }
  }

  .wrong {
    color: var(--critical);
  }
</style>
