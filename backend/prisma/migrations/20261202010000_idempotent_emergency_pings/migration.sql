ALTER TABLE "emergency_location_pings" ADD COLUMN "client_id" TEXT;
CREATE UNIQUE INDEX "emergency_location_pings_client_id_key" ON "emergency_location_pings"("client_id");
