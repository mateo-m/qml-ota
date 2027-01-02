<script lang="ts">
  import { createInfiniteQuery } from "@tanstack/svelte-query";

  import { organizationLogQuery } from "./log.ts";
  import LogList from "./LogList.svelte";
  import PageHeader from "./PageHeader.svelte";
  import type { Organization } from "./people.ts";

  type Props = { organization: Organization };

  const { organization }: Props = $props();

  const log = createInfiniteQuery(() => organizationLogQuery(organization));
</script>

<svelte:head><title>Log of {organization.name} · Updates</title></svelte:head>

<PageHeader title="Log" />

<LogList query={log} empty="Nothing happened yet." />
