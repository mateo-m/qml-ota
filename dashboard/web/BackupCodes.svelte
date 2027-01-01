<script lang="ts">
  import CopyButton from "./CopyButton.svelte";

  type Props = { codes: readonly string[] };

  const { codes }: Props = $props();

  const text = $derived(`${codes.join("\n")}\n`);
</script>

<p>
  Without your authenticator app you can sign in with one of these codes. Each one works once. Save them now, because
  you cannot see them again.
</p>
<ul translate="no">
  {#each codes as code (code)}<li><code>{code}</code></li>{/each}
</ul>
<div class="ways">
  <CopyButton label="Copy codes" {text} />
  <a class="button" download="qml-ota-backup-codes.txt" href="data:text/plain;charset=utf-8,{encodeURIComponent(text)}">
    Download
  </a>
</div>

<style>
  ul {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.375rem 1rem;
    padding: 1rem;
    border-radius: var(--radius);
    background: var(--fill);
  }

  .ways {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.5rem;
  }
</style>
