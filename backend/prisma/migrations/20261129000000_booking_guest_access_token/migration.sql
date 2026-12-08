ALTER TABLE "Booking"
ADD COLUMN "guestAccessToken" TEXT,
ADD COLUMN "guestAccessTokenExpiresAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Booking_guestAccessToken_key" ON "Booking"("guestAccessToken");
