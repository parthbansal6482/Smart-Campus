CREATE TYPE "ElectricalMode" AS ENUM ('AUTOMATIC', 'MANUAL');

CREATE TABLE "room_electrical_settings" (
    "room_id" TEXT NOT NULL,
    "mode" "ElectricalMode" NOT NULL DEFAULT 'AUTOMATIC',
    "delay_minutes" INTEGER NOT NULL DEFAULT 20 CHECK ("delay_minutes" BETWEEN 1 AND 240),
    "relay_names" JSONB NOT NULL DEFAULT '{}',
    CONSTRAINT "room_electrical_settings_pkey" PRIMARY KEY ("room_id"),
    CONSTRAINT "room_electrical_settings_room_id_fkey" FOREIGN KEY ("room_id")
        REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
