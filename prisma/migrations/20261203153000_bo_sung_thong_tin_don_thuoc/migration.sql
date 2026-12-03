-- PHA-54: lưu đủ thông tin đơn thuốc nhập ở POS.
ALTER TABLE "orders"
  ADD COLUMN "prescribedAt" DATE,
  ADD COLUMN "prescriptionFacility" VARCHAR(200),
  ADD COLUMN "prescriptionDiagnosis" VARCHAR(500);
