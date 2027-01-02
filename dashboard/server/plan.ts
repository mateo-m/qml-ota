import { Problem } from "../../src/problem.js";

/**
 * Everything that a plan can limit. There are no plans yet, so no channel has one.
 *
 * A limit can refuse a new upload, channel or person, or keep fewer reports. There is none for what devices get, for a
 * return to an older version, for the end of a rollout and for turning updates off. Devices would keep a broken version.
 * A request from a device never asks for a plan, also not for an app that left: its installed launchers ask for years.
 */
export type Plan = {
  /** All uploads of this period, also those above the limit. It only counts, so it costs less than the upload. */
  readonly countUploads: () => { readonly used: number; readonly most: number };
};

/** They count as uploads too, so nobody can work above the limit for ever, and invented reports give no more than these. */
const CORRECTIONS = 3;

/** Above the limit, a channel can still get a few corrections while its devices cannot open a version. */
export const checkUploads = (plan: Plan, isFailing: () => boolean) => {
  const { used, most } = plan.countUploads();

  if (used < most || (used < most + CORRECTIONS && isFailing())) return;

  throw new Problem(
    409,
    `All ${most} uploads of this plan are used. You can still go back to an older version, stop a rollout and turn updates off.`,
  );
};
