-- Phase 6 review: an API key can be limited to specific sales channels (empty = all), so one marketplace's credentials cannot read or cancel another's orders.
ALTER TABLE "api_keys" ADD COLUMN "allowedChannels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
