/** The kinds of sales channel (the `SalesChannelType` enum of the database). */
export const CHANNEL_TYPES = ["MARKETPLACE", "ECOMMERCE", "B2B", "MANUAL"] as const;

export type ChannelTypeValue = (typeof CHANNEL_TYPES)[number];
