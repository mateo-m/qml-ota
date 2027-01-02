<script lang="ts">
  import { createMutation, createQuery } from "@tanstack/svelte-query";

  import { ADDRESS_LENGTH } from "../shared/limits.ts";
  import CopyField from "./CopyField.svelte";
  import DomainRecord from "./DomainRecord.svelte";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import { peopleQuery } from "./people.ts";
  import Retry from "./Retry.svelte";
  import RoleField from "./RoleField.svelte";
  import { saveSsoMutation, type SsoSettings } from "./sso.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { organization: string; settings: SsoSettings; onclose: () => void };

  const { organization, settings, onclose }: Props = $props();

  const { callback, connection } = $derived(settings);

  /** The step stays until the tray is gone, also when the domain is verified and the settings say so. */
  let isVerifying = $state(false);

  const people = createQuery(() => peopleQuery({ slug: organization }));
  const save = createMutation(() => saveSsoMutation(organization));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if isVerifying && connection}
      <DomainRecord {organization} {connection} onclose={close} />
    {:else}
      <Step title={connection ? "Change single sign-on" : "Set up single sign-on"}>
        <p>At your provider, add an OpenID Connect web app with this redirect address. Then copy its values here.</p>
        <CopyField label="Redirect address" text={callback} action="Copy address" />
        {#if people.data}
          <Form
            action={connection ? "Save" : "Continue"}
            sending="Asking the provider"
            mutation={save}
            send={(values) => {
              const clientSecret = getText(values, "secret");

              save.mutate(
                {
                  issuer: getText(values, "issuer").trim(),
                  clientId: getText(values, "client").trim(),
                  ...(clientSecret && { clientSecret }),
                  domain: getText(values, "domain"),
                  role: getText(values, "role"),
                },
                {
                  onSuccess: () => {
                    if (settings.connection?.isProved) close();
                    else isVerifying = true;
                  },
                },
              );
            }}
          >
            <Field
              label="Issuer"
              name="issuer"
              type="url"
              value={connection?.issuer}
              autocomplete="off"
              maxlength={ADDRESS_LENGTH}
              hint="The address of your provider, such as https://accounts.google.com."
              problem="Enter an address, such as https://accounts.google.com."
            />
            <Field
              label="Client ID"
              name="client"
              value={connection?.clientId}
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              maxlength={ADDRESS_LENGTH}
              problem="Enter the client ID."
            />
            <Field
              label="Client secret"
              name="secret"
              type="password"
              autocomplete="new-password"
              required={connection === null}
              maxlength={ADDRESS_LENGTH}
              {...connection && { hint: "Leave it empty to keep the one you have." }}
              problem="Enter the client secret."
            />
            <Field
              label="Email domain"
              name="domain"
              value={connection?.domain}
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              hint="Only people with an email address in this domain can join, such as example.com."
              problem="Enter the part of the email addresses after the @."
            />
            <RoleField label="Role of new people" people={people.data} value={connection?.role} hasOwner={false} />
            {#if connection}
              <p class="quiet small">
                A new provider or domain signs out everyone who came in with single sign-on.
                {#if connection.isRequired}
                  A new domain also turns off <strong>Only allow single sign-on</strong>.
                {/if}
              </p>
            {/if}
          </Form>
        {:else if people.status === "error"}
          <Retry query={people} />
        {/if}
      </Step>
    {/if}
  {/snippet}
</Tray>
