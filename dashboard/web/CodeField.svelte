<script lang="ts">
  import Field from "./Field.svelte";

  const DIGITS = 6;
</script>

<Field
  label="Code"
  name="code"
  inputmode="numeric"
  autocomplete="one-time-code"
  pattern={String.raw`\s*(\d\s*){${DIGITS}}`}
  hint="The {DIGITS} digits that your authenticator app shows."
  problem="Enter the {DIGITS} digits that your authenticator app shows."
  oninput={({ currentTarget }) => {
    if (currentTarget.value.replaceAll(/\D/g, "").length !== DIGITS) return;
    currentTarget.form?.requestSubmit();
    // When the code is wrong, the next one replaces it.
    currentTarget.select();
  }}
/>
