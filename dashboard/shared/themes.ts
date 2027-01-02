/** The colors that a person can choose. Without a choice the page follows the system. */
export const THEMES = ["light", "dark"] as const;

export type Theme = (typeof THEMES)[number];
