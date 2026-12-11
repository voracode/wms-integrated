/** The kinds of sales channel (the `SalesChannelType` enum of the database). */
export const CHANNEL_TYPES = ["MARKETPLACE", "ECOMMERCE", "B2B", "MANUAL"] as const;

export type ChannelTypeValue = (typeof CHANNEL_TYPES)[number];

/** Who receives what the channel's orders ship (the `ChannelFulfilment` enum of the database). */
export const CHANNEL_FULFILMENTS = ["CUSTOMER", "STORE_REPLENISHMENT"] as const;
