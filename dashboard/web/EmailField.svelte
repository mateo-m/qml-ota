<script lang="ts">
  import type { FullAutoFill } from "svelte/elements";

  import Field from "./Field.svelte";

  type Props = {
    autocomplete?: FullAutoFill;
    value?: string | undefined;
    /** Whether the person cannot change the address. */
    isFixed?: boolean;
  };

  const { autocomplete = "username", value, isFixed = false }: Props = $props();
</script>

<Field
  label="Email"
  name="email"
  type="email"
  {autocomplete}
  {value}
  readonly={isFixed}
  problem="Enter an email address, such as name@example.com."
/>
