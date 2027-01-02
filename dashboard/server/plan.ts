import { Problem } from "../../src/problem.js";

/**
 * Everything that a plan can limit. There are no plans yet, so no channel has one.
 *
 * A limit can refuse a new upload, channel or person, or keep fewer reports. There is none for what devices get, for a
 * return to an older version, for the end of a rollout and for turning updates off. Devices would keep a broken version.
 * A request from a device never asks for a plan, also not for an app that left: its installed launchers ask for years.
 */
export type Plan = {
  /**
   * The uploads of this period, and how many of them were corrections above the limit. A plan can get smaller, so `used`
   * and `most` do not tell that. It only counts, so it costs less than the upload. Two channels that upload at the same
   * moment can both get the last one.
   */
  readonly countUploads: () => { readonly used: number; readonly most: number; readonly corrections: number };
};

/** Nobody can work above the limit for ever, and invented reports give no more than these. */
const CORRECTIONS = 3;

/** Above the limit, a few corrections still pass when a device could not open a version in the last days. */
export const checkUploads = (plan: Plan, isFailing: () => boolean) => {
  const { used, most, corrections } = plan.countUploads();

  if (used < most || (corrections < CORRECTIONS && isFailing())) return;

  throw new Problem(
    409,
    `All ${most} uploads of this plan are used. You can still go back to an older version, stop a rollout and turn updates off.`,
  );
};
