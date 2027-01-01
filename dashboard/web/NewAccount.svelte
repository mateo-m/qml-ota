<script lang="ts">
  import { NAME } from "../shared/limits.ts";
  import EmailField from "./EmailField.svelte";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import PasswordField from "./PasswordField.svelte";

  type Props = {
    /** The address of an invitation, which the person cannot change. */
    email?: string;
    mutation: { readonly status: "idle" | "pending" | "success" | "error"; readonly error: Error | null };
    send: (values: { name: string; email: string; password: string }) => void;
  };

  const { email, mutation, send }: Props = $props();
</script>

<Form
  action="Create account"
  sending="Creating account"
  {mutation}
  send={(values) =>
    send({ name: getText(values, "name"), email: getText(values, "email"), password: getText(values, "password") })}
>
  <Field
    label="Name"
    name="name"
    autocomplete="name"
    maxlength={NAME.maxLength}
    hint="Your team sees this name."
    problem="Enter your name."
  />
  <EmailField value={email} isFixed={email !== undefined} />
  <PasswordField label="Password" name="password" />
</Form>
