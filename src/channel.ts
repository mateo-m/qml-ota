// The launcher uses the same pattern in `qml/release.js`, and a test compares the two.
const CHANNEL =
  /^(https:\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])|http:\/\/(127\.0\.0\.1|localhost|\[::1\]))(:\d{1,5})?\/([a-z0-9_~-][a-z0-9_.~-]*\/)+$/i;

/** Whether the launcher accepts this `channel` address. It looks for no updates when it does not. */
export const isChannel = (address: string) => CHANNEL.test(address);

/** The domains that hosts share among their customers. The list is not complete, and the wiki has the same advice for the others. */
const SHARED_DOMAINS = [
  ...["github.io", "gitlab.io", "codeberg.page", "r2.dev", "pages.dev", "workers.dev", "netlify.app", "vercel.app"],
  ...["amazonaws.com", "cloudfront.net", "amplifyapp.com", "web.app", "firebaseapp.com", "googleapis.com", "run.app"],
  ...["windows.net", "azurewebsites.net", "azurestaticapps.net", "digitaloceanspaces.com", "ondigitalocean.app"],
  ...["b-cdn.net", "backblazeb2.com", "fly.dev", "onrender.com", "railway.app", "herokuapp.com"],
];

/** What it means later that an installed app has this address, or null when the domain can move to another host. */
export const explainSharedDomain = (address: string) => {
  const { hostname } = new URL(address);
  const domain = SHARED_DOMAINS.find((domain) => hostname.endsWith(`.${domain}`));

  return domain
    ? `Installed apps keep the address ${hostname}, so they depend on ${domain} until people install a new app package. Use a domain of your own, and you can change the host later.`
    : null;
};
