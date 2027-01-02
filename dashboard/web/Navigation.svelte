<script lang="ts">
  import { createMutation, useQueryClient } from "@tanstack/svelte-query";

  import AppIcon from "./AppIcon.svelte";
  import Avatar from "./Avatar.svelte";
  import { bars } from "./bars.svelte.ts";
  import { channelQuery } from "./channel.ts";
  import icon from "./icon.svg";
  import Icon from "./Icon.svelte";
  import { organizationLogQuery } from "./log.ts";
  import Menu from "./Menu.svelte";
  import MenuItem from "./MenuItem.svelte";
  import { organizationsQuery } from "./organizations.ts";
  import { peopleQuery } from "./people.ts";
  import { getPlace, place } from "./place.svelte.ts";
  import Problem from "./Problem.svelte";
  import { type Membership, signOutMutation, type User } from "./session.ts";
  import ThemeField from "./ThemeField.svelte";
  import { usersQuery } from "./users.ts";

  type Props = {
    organizations: readonly Membership[];
    /** The ones that open only after another sign-in. */
    locked: readonly Pick<Membership, "slug" | "name" | "picture">[];
    /** The organization and the channel on the page. */
    organization: Membership;
    channel: string | undefined;
    user: User;
  };

  const { organizations, locked, organization, channel, user }: Props = $props();

  const client = useQueryClient();
  const signOut = createMutation(() => signOutMutation);

  const isOverview = $derived(channel === undefined && !place.page);
  const channels = $derived(
    organization.channels.map(({ name }) => ({ name, href: getPlace(organization.slug, { channel: name }) })),
  );
</script>

{#snippet link(
  name: string,
  icon: "overview" | "people" | "log" | "settings" | "user" | "organization" | null,
  href: string,
  current: "page" | "true" | undefined,
  prepare?: () => unknown,
)}
  <a
    {href}
    aria-current={current}
    onpointerenter={prepare}
    onfocus={prepare}
    {@attach (node) => {
      if (current) node.scrollIntoView({ block: "nearest", inline: "center" });
    }}
  >
    {#if icon}<Icon name={icon} />{:else}<AppIcon {name} />{/if}
    <span class="name">{name}</span>
  </a>
{/snippet}

{#snippet mark()}
  {#if organization.picture === null}
    <img src={icon} alt="" width="24" height="24" />
  {:else}
    <Avatar name={organization.name} picture={organization.picture} kind="organization" size="small" />
  {/if}
  <span class="name" translate="no">{organization.name}</span>
{/snippet}

<svelte:window onscroll={bars.follow} />

<a class="skip button primary" href="#main">Skip to the content</a>

<div class="side">
  <header>
    {#if organizations.length + locked.length > 1}
      <Menu label="Organization" align="start">
        {#snippet trigger()}
          {@render mark()}
          <span class="quiet"><Icon name="switch" /></span>
        {/snippet}
        {#each organizations as { slug, name, picture } (slug)}
          <MenuItem href={getPlace(slug)} isCurrent={slug === organization.slug}>
            <Avatar {name} {picture} kind="organization" />
            <span class="grow" translate="no">{name}</span>
            {#if slug === organization.slug}<Icon name="check" />{/if}
          </MenuItem>
        {/each}
        {#each locked as { slug, name, picture } (slug)}
          <MenuItem href={getPlace(slug)} isCurrent={false}>
            <Avatar {name} {picture} kind="organization" />
            <span class="grow">
              <span translate="no">{name}</span>
              <span class="quiet small">Needs single sign-on</span>
            </span>
          </MenuItem>
        {/each}
      </Menu>
    {:else}
      <p class="only">{@render mark()}</p>
    {/if}
  </header>

  <nav
    aria-label="Pages"
    class={{ joined: bars.isSmall, away: bars.isAlone }}
    onfocusin={bars.holdFocus}
    onfocusout={bars.releaseFocus}
  >
    <ul>
      {#if channels.length > 1}
        <li>
          {@render link("Overview", "overview", getPlace(organization.slug), isOverview ? "page" : undefined)}
        </li>
      {/if}
      {#if channels.length > 0}<li class="group small" aria-hidden="true">Channels</li>{/if}
      {#each channels as { name, href } (name)}
        <li>
          {@render link(name, null, href, name === channel ? "page" : undefined, () =>
            client.prefetchQuery(channelQuery(name)),
          )}
        </li>
      {/each}
      <li class="group small" aria-hidden="true">Organization</li>
      <li>
        {@render link(
          "People",
          "people",
          getPlace(organization.slug, { page: "people" }),
          place.page === "people" ? "page" : place.page === "roles" ? "true" : undefined,
          () => client.prefetchQuery(peopleQuery(organization)),
        )}
      </li>
      {#if organization.role.abilities.includes("read-log")}
        <li>
          {@render link(
            "Log",
            "log",
            getPlace(organization.slug, { page: "log" }),
            place.page === "log" ? "page" : undefined,
            () => client.prefetchInfiniteQuery(organizationLogQuery(organization)),
          )}
        </li>
      {/if}
      {#if (["edit-organization", "manage-webhooks"] as const).some( (ability) => organization.role.abilities.includes(ability) )}
        <li>
          {@render link(
            "Settings",
            "settings",
            getPlace(organization.slug, { page: "settings" }),
            place.page === "settings" ? "page" : undefined,
          )}
        </li>
      {/if}
      {#if user.isAdmin}
        <li class="group small" aria-hidden="true">Server</li>
        <li>
          {@render link(
            "Users",
            "user",
            getPlace(organization.slug, { page: "users" }),
            place.page === "users" ? "page" : place.page === "server-log" ? "true" : undefined,
            () => client.prefetchQuery(usersQuery),
          )}
        </li>
        <li>
          {@render link(
            "Organizations",
            "organization",
            getPlace(organization.slug, { page: "organizations" }),
            place.page === "organizations" ? "page" : undefined,
            () => client.prefetchQuery(organizationsQuery),
          )}
        </li>
      {/if}
    </ul>
  </nav>

  <div class="account">
    <Menu label="Account" align="end">
      {#snippet trigger()}
        <Avatar name={user.name} picture={user.picture} />
        <span class="name" translate="no">{user.name}</span>
        <span class="quiet"><Icon name="switch" /></span>
      {/snippet}
      <div class="person">
        <p translate="no">{user.name}</p>
        <p class="quiet small" translate="no">{user.email}</p>
      </div>
      <ThemeField />
      <MenuItem
        href={getPlace(organization.slug, { page: "account" })}
        isCurrent={place.page === "account" || place.page === "security"}
      >
        Account and sign-in
      </MenuItem>
      <!-- In the account of another person, the bar at the foot has the way out. -->
      {#if !user.impersonator}
        {#if signOut.status === "error"}<Problem error={signOut.error} />{/if}
        <MenuItem onselect={() => signOut.status === "pending" || signOut.mutate()}>Sign out</MenuItem>
      {/if}
    </Menu>
  </div>
</div>

<style>
  .skip {
    position: fixed;
    z-index: var(--layer-skip);
    inset-block-start: 0.5rem;
    inset-inline-start: 0.5rem;

    &:not(:focus) {
      clip-path: inset(50%);
      pointer-events: none;
    }
  }

  /* On a narrow page its parts are in the grid of the page, so the first row scrolls away, and the tabs stay. */
  .side {
    display: contents;
  }

  header,
  .account {
    align-self: end;
    margin-block: calc(0.5rem + env(safe-area-inset-top)) 0.25rem;
    margin-inline: 0.5rem;
  }

  header {
    justify-self: start;
    max-inline-size: 100%;
    font-weight: 600;
  }

  .account {
    grid-area: 1 / 2;
  }

  img {
    flex: none;
  }

  .only {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-block-size: 2.5rem;
    padding-inline: 0.5rem;
  }

  .name {
    overflow: clip;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .grow {
    display: grid;
    flex: 1;

    .small {
      font-weight: 400;
    }
  }

  .person {
    margin-block-end: 0.5rem;
    padding: 0.375rem 0.5rem;
    font-weight: 600;
    overflow-wrap: anywhere;

    .small {
      font-weight: 400;
    }
  }

  .group {
    display: none;
  }

  nav {
    anchor-scope: --link;
    position: sticky;
    z-index: var(--layer-bar);
    inset-block-start: calc(0.5rem + env(safe-area-inset-top));
    grid-area: 2 / 1 / auto / -1;
    min-inline-size: 0;
    margin: 0 0.5rem 0.5rem;

    /* Its own glass goes when the glass of the title is under both. */
    &::before {
      content: "";
      position: absolute;
      inset: 0;
      border: 1px solid var(--glass-edge);
      border-radius: var(--radius-card);
      background: var(--glass) padding-box;
      backdrop-filter: var(--frost);
      box-shadow: var(--shadow-near);
      transition: opacity 200ms ease;
    }

    &.joined::before {
      opacity: 0;
    }
  }

  /* On a narrow page the links are tabs, with a line under the one that is open. */
  ul {
    position: relative;
    display: flex;
    padding-inline: 0.25rem;
    border-radius: var(--radius-card);
    overflow: auto hidden;
    overscroll-behavior: contain;
    scrollbar-width: none;

    &::before {
      content: "";
      position: absolute;
      position-anchor: --link;
      inset-block-end: 0;
      inset-inline-start: calc(anchor(start) + 0.625rem);
      inline-size: calc(anchor-size(inline) - 1.25rem);
      block-size: 2px;
      background: var(--primary);
    }
  }

  li {
    flex: none;
  }

  a:not(.skip) {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-block-size: 2.75rem;
    padding-inline: 0.625rem;
    border-radius: var(--radius);
    font-weight: 500;
    text-decoration: none;
    color: var(--text-quiet);

    &:focus-visible {
      outline-offset: -3px;
    }

    &:active {
      color: var(--text);
    }

    @media (hover: hover) and (pointer: fine) {
      &:hover {
        color: var(--text);
      }
    }

    &[aria-current] {
      anchor-name: --link;
      color: var(--text);

      @supports not (anchor-name: --link) {
        box-shadow: inset 0 -2px var(--primary);
      }
    }
  }

  @media (width < 56rem) {
    a:not(.skip) > :global(svg) {
      display: none;
    }

    .account .name {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      clip-path: inset(50%);
    }

    .account :global(.name + .quiet) {
      display: none;
    }
  }

  /* With reduced motion the tabs always stay. */
  @media (width < 56rem) and (prefers-reduced-motion: no-preference) {
    nav {
      transition:
        opacity 200ms ease,
        translate 360ms var(--spring);

      &.away {
        opacity: 0;
        translate: 0 calc(-3.25rem - env(safe-area-inset-top));
      }
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    ul::before {
      transition:
        inset-inline-start 300ms var(--spring),
        inline-size 300ms var(--spring);
    }
  }

  @media (width >= 56rem) {
    .side {
      position: sticky;
      z-index: var(--layer-bar);
      inset-block-start: 0.75rem;
      display: grid;
      grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr);
      align-items: center;
      gap: 0.75rem;
      block-size: calc(100dvb - 1.5rem);
      padding: 0.5rem;
      border: 1px solid var(--glass-edge);
      border-radius: var(--radius-card);
      background: var(--glass) padding-box;
      backdrop-filter: var(--frost);
      box-shadow: var(--shadow-near);
      overflow: clip;
    }

    header,
    .account {
      align-self: auto;
      margin: 0;
    }

    header {
      justify-self: stretch;
    }

    .account {
      grid-area: 3 / 1;
    }

    .account .name {
      flex: 1;
    }

    .group {
      display: block;
      padding: 1rem 0.5rem 0.25rem;
      font-weight: 500;
      color: var(--text-quiet);
    }

    nav {
      position: static;
      grid-area: 2 / 1;
      align-self: stretch;
      margin: 0;
      overflow: hidden auto;

      &::before {
        content: none;
      }
    }

    ul {
      flex-direction: column;
      gap: 1px;
      padding: 0;
      border-radius: 0;
      overflow: visible;

      &::before {
        content: none;
      }
    }

    a:not(.skip) {
      min-block-size: 2rem;
      padding-inline: 0.5rem;

      @media (pointer: coarse) {
        min-block-size: 2.75rem;
      }

      @media (hover: hover) and (pointer: fine) {
        &:hover {
          background: var(--fill);
        }
      }

      &[aria-current] {
        background: linear-gradient(in oklab, var(--fill), color-mix(in oklab, var(--fill), var(--fill-strong)));
        box-shadow: none;

        @media (forced-colors: active) {
          outline: 1px solid Highlight;
          outline-offset: -1px;
        }
      }
    }
  }
</style>
