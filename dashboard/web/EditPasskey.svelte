<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { NAME } from "../shared/limits.ts";
  import { type Passkey, removePasskeyMutation, renamePasskeyMutation } from "./account.ts";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { passkey: Passkey; onclose: () => void };

  const { passkey, onclose }: Props = $props();

  let isRemoving = $state(false);

  const rename = createMutation(() => renamePasskeyMutation(passkey.id));
  const remove = createMutation(() => removePasskeyMutation(passkey.id));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if isRemoving}
      <Step
        title="Remove {passkey.name}?"
        onback={() => (isRemoving = false)}
        other={{ label: "Keep passkey", onclick: close }}
      >
        <p>You cannot sign in with this passkey any more. Delete it in your password manager too.</p>
        <Form
          action="Remove passkey"
          sending="Removing passkey"
          tone="danger"
          mutation={remove}
          send={() => remove.mutate(undefined, { onSuccess: close })}
        />
      </Step>
    {:else}
      <Step title={passkey.name} other={{ label: "Remove passkey", onclick: () => (isRemoving = true) }}>
        <Form
          action="Save name"
          sending="Saving name"
          mutation={rename}
          send={(values) => rename.mutate(getText(values, "name"), { onSuccess: close })}
        >
          <Field
            label="Name"
            name="name"
            value={passkey.name}
            autocomplete="off"
            maxlength={NAME.maxLength}
            problem="Enter a name for the passkey."
          />
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>
