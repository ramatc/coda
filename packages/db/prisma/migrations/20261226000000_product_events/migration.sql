-- CreateEnum
CREATE TYPE "product_event_type" AS ENUM ('RECOMMENDATION_IMPRESSION', 'RECOMMENDATION_OPENED', 'RECOMMENDATION_SAVED', 'RECOMMENDATION_DISMISSED', 'RECOMMENDATION_LISTENED', 'RECOMMENDATION_RATED', 'LISTENING_QUEUE_REMOVED');

-- CreateTable
CREATE TABLE "product_events" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" "product_event_type" NOT NULL,
    "album_id" UUID NOT NULL,
    "recommendation_id" UUID,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "day" DATE NOT NULL,

    CONSTRAINT "product_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_events_type_occurred_at_idx" ON "product_events"("type", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "product_events_user_id_type_album_id_day_key" ON "product_events"("user_id", "type", "album_id", "day");

-- AddForeignKey
ALTER TABLE "product_events" ADD CONSTRAINT "product_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
