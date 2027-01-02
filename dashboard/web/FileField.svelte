<script lang="ts">
  import type { HTMLInputAttributes } from "svelte/elements";

  import Icon from "./Icon.svelte";
  import { getSteps } from "./steps.svelte.ts";

  type Props = Omit<HTMLInputAttributes, "type" | "class" | "ondrop"> & {
    /** What the field holds, or what to choose. */
    label: string;
    hint: string;
    /** What a person with a mouse can read after the hint. */
    dropHint: string;
    icon: "folder" | "picture";
    isFull: boolean;
    problem: string | null;
    /** More about what the field holds. */
    note?: string | null;
    ondrop: (transfer: DataTransfer) => void;
  };

  const { label, hint, dropHint, icon, isFull, problem, note = null, ondrop, ...input }: Props = $props();
  const id = $props.id();

  const steps = getSteps();

  /** The server already gets what the field holds. */
  const isSending = $derived(steps?.submit?.isSending ?? false);

  let isOver = $state(false);
</script>

<div class="field">
  <label
    class={{ over: isOver, full: isFull }}
    ondragover={(event) => {
      event.preventDefault();
      if (!isSending) isOver = true;
      else if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    }}
    ondragleave={() => (isOver = false)}
    ondrop={(event) => {
      event.preventDefault();
      event.stopPropagation();
      isOver = false;
      if (event.dataTransfer && !isSending) ondrop(event.dataTransfer);
    }}
  >
    <span class={["icon", { wrong: isFull && problem }]}
      ><Icon name={isFull ? (problem ? "warning" : "check") : icon} /></span
    >
    <span class="name">{label}</span>
    <span class="quiet small"
      >{hint}{#if !isFull}<span class="fine">{dropHint}</span>{/if}</span
    >
    <input class="hidden-label" {...input} type="file" disabled={isSending} aria-describedby="{id}-note" />
  </label>
  <p id="{id}-note" class={["small", problem ? "wrong" : "quiet"]} aria-live="polite">{problem ?? note ?? ""}</p>
</div>

<style>
  .field {
    display: grid;
    gap: 0.375rem;
  }

  label {
    position: relative;
    display: grid;
    justify-items: center;
    gap: 0.125rem;
    padding: 1.5rem 1rem;
    border: 1px dashed var(--edge-field);
    border-radius: var(--radius);
    text-align: center;
    cursor: pointer;
    transition:
      background-color 140ms ease,
      border-color 140ms ease;

    &.full {
      border-style: solid;
      border-color: var(--line);
      background: var(--fill);
    }

    &.over {
      border-color: var(--primary);
      background: color-mix(in oklch, transparent, var(--primary) 8%);
    }

    &:has(:focus-visible) {
      outline: 2px solid var(--primary);
      outline-offset: 2px;
    }

    &:active {
      background: var(--fill);
    }

    &:has(:disabled) {
      cursor: progress;
    }

    @media (hover: hover) and (pointer: fine) {
      &:hover:not(.over) {
        background: var(--fill);
      }
    }
  }

  .icon {
    font-size: var(--size-name);
    color: var(--text-quiet);
  }

  .name {
    font-weight: 500;
    overflow-wrap: anywhere;
  }

  p:empty {
    display: none;
  }

  .wrong {
    color: var(--critical);
  }

  @media not ((hover: hover) and (pointer: fine)) {
    .fine {
      display: none;
    }
  }
</style>
