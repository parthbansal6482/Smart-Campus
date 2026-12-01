CREATE TYPE "PrescriptionReviewStatus" AS ENUM ('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED');
ALTER TABLE "medicine_orders"
  ADD COLUMN "prescription_review_status" "PrescriptionReviewStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
  ADD COLUMN "prescription_review_note" TEXT,
  ADD COLUMN "prescription_reviewed_at" TIMESTAMP(3),
  ADD COLUMN "prescription_reviewed_by_id" TEXT;
CREATE INDEX "medicine_orders_prescription_review_status_idx" ON "medicine_orders"("prescription_review_status");
