<script lang="ts">
  import { createInfiniteQuery } from "@tanstack/svelte-query";

  import { accountLogQuery } from "./log.ts";
  import LogList from "./LogList.svelte";
  import PageHeader from "./PageHeader.svelte";
  import { getPlace } from "./place.svelte.ts";

  type Props = {
    /** The organization that the links stay in. */
    organization: string;
    /** The address of the person. */
    email: string;
  };

  const { organization, email }: Props = $props();

  const log = createInfiniteQuery(() => accountLogQuery);
</script>

<svelte:head><title>Security log · Updates</title></svelte:head>

<PageHeader title="Security log" parents={[{ name: "Account", href: getPlace(organization, { page: "account" }) }]} />

<LogList
  query={log}
  owner={email}
  empty="Nothing happened yet. Sign-ins and changes of your account stay here for one year."
/>
