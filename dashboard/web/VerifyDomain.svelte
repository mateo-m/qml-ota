<script lang="ts">
  import DomainRecord from "./DomainRecord.svelte";
  import type { Connection } from "./sso.ts";
  import Tray from "./Tray.svelte";

  type Props = { organization: string; connection: Connection; onclose: () => void };

  const { organization, connection, onclose }: Props = $props();
</script>

<Tray {onclose}>
  {#snippet children(close)}<DomainRecord {organization} {connection} onclose={close} />{/snippet}
</Tray>
