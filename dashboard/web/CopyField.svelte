<!-- A text that the person takes to another place. -->
<script lang="ts">
  import CopyButton from "./CopyButton.svelte";

  type Props = {
    label: string;
    text: string;
    /** What the button copies, such as "Copy address". */
    action: string;
  };

  const { label, text, action }: Props = $props();
  const id = $props.id();
</script>

<div role="group" aria-labelledby={id}>
  <p {id} class="label">{label}</p>
  <p class="text small"><code translate="no">{text}</code></p>
  <CopyButton label={action} {text} />
</div>

<style>
  div {
    display: grid;
    gap: 0.375rem;
  }

  .label {
    font-weight: 500;
  }

  .text {
    padding: 0.625rem 0.75rem;
    border-radius: var(--radius);
    background: var(--fill);
    user-select: all;
  }
</style>
