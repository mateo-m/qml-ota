<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";

  import Account from "./Account.svelte";
  import { bars } from "./bars.svelte.ts";
  import Centered from "./Centered.svelte";
  import Channel from "./Channel.svelte";
  import Connect from "./Connect.svelte";
  import ConnectCode from "./ConnectCode.svelte";
  import ConnectGate from "./ConnectGate.svelte";
  import Failed from "./Failed.svelte";
  import Impersonation from "./Impersonation.svelte";
  import Invitation from "./Invitation.svelte";
  import Loading from "./Loading.svelte";
  import Locked from "./Locked.svelte";
  import Log from "./Log.svelte";
  import { pageIn, pageOut } from "./motion.ts";
  import Navigation from "./Navigation.svelte";
  import NoChannels from "./NoChannels.svelte";
  import Organizations from "./Organizations.svelte";
  import Overview from "./Overview.svelte";
  import People from "./People.svelte";
  import { getPlace, place } from "./place.svelte.ts";
  import Reset from "./Reset.svelte";
  import Roles from "./Roles.svelte";
  import SecurityLog from "./SecurityLog.svelte";
  import ServerLog from "./ServerLog.svelte";
  import { getReach, sessionQuery } from "./session.ts";
  import Settings from "./Settings.svelte";
  import Setup from "./Setup.svelte";
  import SignIn from "./SignIn.svelte";
  import SignOut from "./SignOut.svelte";
  import SsoReturn from "./SsoReturn.svelte";
  import Users from "./Users.svelte";

  const session = createQuery(() => sessionQuery);

  /** The order of the links under the channels. A page inside another one comes after it. */
  const AFTER_CHANNELS = {
    people: 1,
    roles: 2,
    log: 3,
    settings: 4,
    users: 5,
    organizations: 6,
    "server-log": 7,
    account: 8,
    security: 9,
  };

  type View = { organization: string; link: number };

  let last: View | undefined;
  let side = 0;

  /** The new page comes from the side of its link. */
  const setSide = (view: View) => () => {
    side = last?.organization === view.organization ? Math.sign(view.link - last.link) : 0;
    last = view;
  };

  // Svelte calls the functions that these two return after `setSide`.
  const enter = (_node: HTMLElement) => () => pageIn(side, place.isDrawn);
  const exit = (node: HTMLElement) => {
    const leave = pageOut(node);

    return () => leave(side, place.isDrawn);
  };
</script>

{#if place.reset}
  <Reset token={place.reset} />
{:else if place.setup}
  <Setup code={place.setup} />
{:else if place.invitation}
  <Invitation id={place.invitation} />
{:else if place.sso}
  <SsoReturn answer={place.sso} />
{:else if place.code}
  {@const { code } = place}
  <ConnectGate name="an app">
    {#snippet children(email)}<ConnectCode {code} {email} />{/snippet}
  </ConnectGate>
{:else if place.request}
  {#if place.request.clientId === null}
    <Centered title="Connect an app">
      <p>The dashboard cannot use this request. Remove the dashboard from the app, and add it again.</p>
      <a class="button" href="/">Open the dashboard</a>
    </Centered>
  {:else}
    <Connect {...place.request} clientId={place.request.clientId} />
  {/if}
{:else if session.status === "pending"}
  <Loading />
{:else if session.data === undefined}
  <main><div class="page"><Failed query={session} /></div></main>
{:else if session.data.status === "signed-out"}
  <SignIn isNew={session.data.isNew} />
{:else}
  {const { organizations, locked, user } = $derived(session.data)}
  {const organization = $derived(
    organizations.find(({ slug }) => slug === place.organization) ??
      organizations.find(({ channels }) => channels.some(({ name }) => name === place.channel)) ??
      organizations[0],
  )}
  {const closed = $derived(
    locked.find(({ slug }) => slug === place.organization) ?? (organization ? undefined : locked[0]),
  )}
  {#if closed && !organization && (place.page === "account" || place.page === "security")}
    <!-- The account belongs to the person, also while nothing else is open. -->
    {#key getReach(user)}
      <main class="own" {@attach bars.leaveOutTabs}>
        <div class="page">
          {#if place.page === "account"}
            <Account {user} organization={closed.slug} parents={[{ name: closed.name, href: getPlace(closed.slug) }]} />
          {:else}
            <SecurityLog organization={closed.slug} email={user.email} />
          {/if}
        </div>
      </main>
    {/key}
  {:else if closed}
    <Locked
      slug={closed.slug}
      name={closed.name}
      others={organization ? [organization] : locked.filter(({ slug }) => slug !== closed.slug)}
      isOpenElsewhere={organization !== undefined}
    />
  {:else if !organization}
    <Centered title="You are not in an organization">
      <p>Ask an admin of your organization for an invitation.</p>
      <SignOut />
    </Centered>
  {:else if place.organization !== null && place.organization !== organization.slug}
    <Centered title="You cannot open this organization">
      <p>It does not exist any more, or you are not in it.</p>
      <a class="button" href={getPlace(organization.slug)}>Open {organization.name}</a>
    </Centered>
  {:else}
    {const { channels } = $derived(organization)}
    {const number = $derived(
      place.page ? 0 : channels.length === 1 ? 1 : channels.findIndex(({ name }) => name === place.channel) + 1,
    )}
    {const channel = $derived(channels[number - 1]?.name)}
    <!-- Another person can sign in from another tab, and must not see what the one before had open. -->
    {#key getReach(user)}
      <div class="app">
        <Navigation {organizations} {locked} {organization} {channel} {user} />
        {const link = $derived(place.page ? channels.length + AFTER_CHANNELS[place.page] : number)}
        <div class="content">
          <main id="main" tabindex="-1">
            {#key `${organization.slug} ${link}`}
              <div class="page" in:enter out:exit {@attach setSide({ organization: organization.slug, link })}>
                {#if place.page === "account"}
                  <Account {user} organization={organization.slug} />
                {:else if place.page === "security"}
                  <SecurityLog organization={organization.slug} email={user.email} />
                {:else if place.page === "settings"}
                  <Settings {organization} isAdmin={user.isAdmin} />
                {:else if place.page === "users"}
                  <Users organization={organization.slug} />
                {:else if place.page === "organizations"}
                  <Organizations organization={organization.slug} />
                {:else if place.page === "server-log"}
                  <ServerLog organization={organization.slug} />
                {:else if place.page === "people"}
                  <People {organization} />
                {:else if place.page === "roles"}
                  <Roles {organization} />
                {:else if place.page === "log"}
                  <Log {organization} />
                {:else if channel !== undefined}
                  <Channel name={channel} overview={channels.length > 1 ? getPlace(organization.slug) : null} />
                {:else if channels.length > 0}
                  <Overview {organization} />
                {:else}
                  <NoChannels {organization} isAdmin={user.isAdmin} />
                {/if}
              </div>
            {/key}
          </main>
          {#if user.impersonator}<Impersonation name={user.name} />{/if}
        </div>
      </div>
    {/key}
  {/if}
{/if}

<style>
  /* A short page and a long page have the same width. */
  :global(:root):has(.app) {
    scrollbar-gutter: stable;
  }

  .app {
    display: grid;
    grid-template: auto auto 1fr / minmax(0, 1fr) auto;
    min-block-size: 100dvb;
    /* A page that moves in from the side does not make the window wider. */
    overflow-x: clip;
  }

  /* On a short page too, what comes after the page is at the foot of the window. */
  .content {
    display: flex;
    grid-area: 3 / 1 / auto / -1;
    flex-direction: column;
    min-inline-size: 0;
  }

  /* The next page is under the bars when something scrolls into view. A scroll padding of the page would count for the
     bars too, and the page would jump each time a button in them gets the focus. */
  main,
  main :global(*) {
    scroll-margin-block-start: calc(var(--bar-top) + 3.5rem);
  }

  main {
    flex: 1;

    /* Under the tabs, which stay when the row above them scrolls away. */
    --bar-top: calc(3.375rem + env(safe-area-inset-top));

    &:focus-visible {
      outline-color: transparent;
    }
  }

  .own {
    --bar-top: calc(0.75rem + env(safe-area-inset-top));

    .page {
      padding-block-start: var(--bar-top);
    }
  }

  .page {
    padding: 0.5rem var(--gap) calc(var(--gap) + env(safe-area-inset-bottom));
  }

  @media (width >= 56rem) {
    .app {
      grid-template: auto / 14.5rem minmax(0, 1fr);
      min-block-size: 0;
      align-items: start;
      padding-block-start: 0.75rem;
      padding-inline-start: 0.75rem;
    }

    .content {
      grid-area: auto;
      align-self: stretch;
    }

    main {
      inline-size: min(100%, 64rem);
      margin-inline: auto;

      --bar-top: 0.75rem;
    }

    .page {
      padding-block: 0 var(--gap);
    }
  }
</style>
