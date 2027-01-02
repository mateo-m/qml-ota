<script lang="ts">
  import { canGive } from "../shared/permissions.ts";
  import { describeRole } from "./abilities.ts";
  import ChoiceField from "./ChoiceField.svelte";
  import { getRoleName } from "./format.ts";
  import type { People } from "./people.ts";

  type Props = { people: People; value: string };

  const { people, value }: Props = $props();

  const choices = $derived(
    people.roles
      .filter((role) => canGive(people.role, role) && (role.name === "owner" || people.members.length > 0))
      .map((role) => ({ value: role.name, name: getRoleName(role.name), hint: describeRole(role) })),
  );
</script>

<ChoiceField label="Role" name="role" {value} {choices} />
