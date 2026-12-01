ALTER TABLE "bookings" ADD COLUMN "booking_date" DATE;
ALTER TABLE "bookings" ADD COLUMN "slot_start_minute" INTEGER;

-- Preserve the date/slot identity of existing bookings while keeping their
-- original start/end timestamps for historical compatibility.
UPDATE "bookings"
SET
  "booking_date" = ("start_time" AT TIME ZONE 'Asia/Kolkata')::date,
  "slot_start_minute" = EXTRACT(HOUR FROM ("start_time" AT TIME ZONE 'Asia/Kolkata'))::integer * 60
    + EXTRACT(MINUTE FROM ("start_time" AT TIME ZONE 'Asia/Kolkata'))::integer
WHERE "booking_date" IS NULL;

CREATE INDEX "bookings_room_booking_date_slot_idx"
  ON "bookings"("room_id", "booking_date", "slot_start_minute", "status");

CREATE UNIQUE INDEX "bookings_active_room_date_slot_key"
  ON "bookings"("room_id", "booking_date", "slot_start_minute")
  WHERE "booking_date" IS NOT NULL
    AND "slot_start_minute" IS NOT NULL
    AND "status" <> 'CANCELLED';
