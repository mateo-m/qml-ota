export const PASSWORD = { minLength: 12, maxLength: 128 } as const;

export const NAME = { minLength: 1, maxLength: 100 } as const;

export const ROLE_NAME = { minLength: 1, maxLength: 40 } as const;

/** The side of a picture in pixels. The browser makes it, and the server takes no other size. */
export const PICTURE_SIZE = 192;

export const MB = 1024 * 1024;

export const UPLOAD_MB = 128;

export const MOST_WEBHOOKS = 10;

/** How many finished deliveries a webhook keeps. */
export const MOST_DELIVERIES = 30;

export const ADDRESS_LENGTH = 2000;
