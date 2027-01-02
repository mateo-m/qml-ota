<script lang="ts">
  import type { Delivery } from "./webhooks.ts";

  type Props = { status: Delivery["status"] };

  const { status }: Props = $props();

  const SHOWN = {
    delivered: { word: "Delivered", tone: "good" },
    waiting: { word: "Waiting", tone: null },
    failed: { word: "Failed", tone: "critical" },
  } as const;
</script>

<span class={["badge", SHOWN[status].tone]}>{SHOWN[status].word}</span>
