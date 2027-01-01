<script lang="ts">
  import { PASSWORD } from "../shared/limits.ts";
  import Field from "./Field.svelte";

  type Props = { label: string; name: string };

  const { label, name }: Props = $props();
</script>

<Field
  {label}
  {name}
  type="password"
  autocomplete="new-password"
  minlength={PASSWORD.minLength}
  maxlength={PASSWORD.maxLength}
  hint="At least {PASSWORD.minLength} characters."
  problem="Use at least {PASSWORD.minLength} characters."
/>
