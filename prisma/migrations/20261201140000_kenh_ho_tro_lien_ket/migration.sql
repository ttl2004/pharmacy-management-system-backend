-- CreateTable
CREATE TABLE "support_links" (
    "id" UUID NOT NULL,
    "label" VARCHAR(50) NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "support_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_links_url_key" ON "support_links"("url");
CREATE INDEX "support_links_sort_order_idx" ON "support_links"("sort_order");
