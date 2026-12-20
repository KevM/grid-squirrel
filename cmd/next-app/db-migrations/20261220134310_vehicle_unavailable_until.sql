-- Vehicle-level scheduling constraint only. No calendar or trip identifier.
ALTER TABLE "SiteLoadProfile" ADD COLUMN IF NOT EXISTS vehicle_unavailable_until timestamptz;
