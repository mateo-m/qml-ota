<script lang="ts">
  import { canGive } from "../shared/permissions.ts";
  import { describeRole } from "./abilities.ts";
  import ChoiceField from "./ChoiceField.svelte";
  import { getRoleName } from "./format.ts";
  import type { People } from "./people.ts";

  type Props = {
    people: People;
    /** The role that the person has now. */
    value?: string | undefined;
    label?: string;
    /** Whether the person can choose the role of an owner. */
    hasOwner?: boolean;
  };

  const { people, value, label = "Role", hasOwner = true }: Props = $props();

  const roles = $derived(
    people.roles.filter(
      (role) => canGive(people.role, role) && (role.name === "owner" ? hasOwner : people.members.length > 0),
    ),
  );
  // Someone with a role of their own may be unable to give the role of a member.
  const first = $derived(
    roles.find(({ name }) => name === "member") ??
      roles.toSorted((one, other) => one.abilities.length - other.abilities.length)[0],
  );
  const choices = $derived(
    roles.map((role) => ({ value: role.name, name: getRoleName(role.name), hint: describeRole(role) })),
  );
</script>

<ChoiceField {label} name="role" value={value ?? first?.name ?? ""} {choices} />
