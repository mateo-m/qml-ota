<script lang="ts">
  import { PASSWORD } from "../shared/limits.ts";
  import Field from "./Field.svelte";

  type Props = { label: string };

  const { label }: Props = $props();
</script>

<Field
  {label}
  name="current"
  type="password"
  autocomplete="current-password"
  maxlength={PASSWORD.maxLength}
  problem="Enter your {label.toLowerCase()}."
/>
