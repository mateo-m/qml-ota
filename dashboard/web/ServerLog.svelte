<script lang="ts">
  import { createInfiniteQuery } from "@tanstack/svelte-query";

  import { serverLogQuery } from "./log.ts";
  import LogList from "./LogList.svelte";
  import PageHeader from "./PageHeader.svelte";
  import { getPlace } from "./place.svelte.ts";

  type Props = {
    /** The organization that the links stay in. */
    organization: string;
  };

  const { organization }: Props = $props();

  const log = createInfiniteQuery(() => serverLogQuery);
</script>

<svelte:head><title>Server log · Updates</title></svelte:head>

<PageHeader title="Server log" parents={[{ name: "Users", href: getPlace(organization, { page: "users" }) }]} />

<LogList query={log} empty="Nothing happened yet. What server admins do to accounts and organizations stays here." />
