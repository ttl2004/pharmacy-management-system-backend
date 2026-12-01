-- CreateTable
CREATE TABLE "ddinter_drugs" (
    "DDInterID" VARCHAR(20) NOT NULL,
    "Drug" TEXT NOT NULL,

    CONSTRAINT "ddinter_drugs_pkey" PRIMARY KEY ("DDInterID")
);

-- CreateTable
CREATE TABLE "interaction_notes" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "ref_key" VARCHAR(300) NOT NULL,
    "content" VARCHAR(2000) NOT NULL,
    "source_hash" VARCHAR(64) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_id" UUID NOT NULL,
    "updated_by_name" VARCHAR(150) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "interaction_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "interaction_notes_kind_ref_key_key" ON "interaction_notes"("kind", "ref_key");
