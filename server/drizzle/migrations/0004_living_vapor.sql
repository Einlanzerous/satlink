CREATE TABLE "alert_state" (
	"subject" text PRIMARY KEY NOT NULL,
	"down" boolean NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"client_id" uuid NOT NULL,
	"message" text NOT NULL,
	"posted_at" timestamp with time zone
);
