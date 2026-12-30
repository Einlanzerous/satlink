CREATE TABLE "incident_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "incident_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"incident_id" uuid NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"client_id" uuid NOT NULL,
	"detail" text NOT NULL,
	CONSTRAINT "incident_events_kind_valid" CHECK ("incident_events"."kind" IN ('detected', 'resolved', 'post_ok', 'post_failed')),
	CONSTRAINT "incident_events_detail_bounded" CHECK (char_length("incident_events"."detail") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"signal" text NOT NULL,
	"state" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "incidents_state_valid" CHECK ("incidents"."state" IN ('detected', 'investigating', 'mitigated', 'resolved', 'retro')),
	CONSTRAINT "incidents_resolved_consistent" CHECK (("incidents"."state" = 'resolved') = ("incidents"."resolved_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incident_events_incident_idx" ON "incident_events" USING btree ("incident_id","ts");--> statement-breakpoint
CREATE INDEX "incident_events_ts_idx" ON "incident_events" USING btree ("ts");--> statement-breakpoint
CREATE UNIQUE INDEX "incident_events_client_kind_uniq" ON "incident_events" USING btree ("client_id","kind") WHERE "incident_events"."kind" <> 'post_failed';--> statement-breakpoint
CREATE UNIQUE INDEX "incidents_one_open_per_subject" ON "incidents" USING btree ("subject") WHERE "incidents"."resolved_at" IS NULL;--> statement-breakpoint
CREATE INDEX "incidents_opened_at_idx" ON "incidents" USING btree ("opened_at");
--> statement-breakpoint
-- SATL-40 cutover: carry the 0004 outbox (`alert_state`, one row per watched service, a few dozen at
-- most, so this is a plain statement and not a batched backfill) into the new tables, so the first
-- deploy neither re-posts an outage that was posted, nor forgets one that is still down, nor drops
-- a post that is still owed. `alert_state` itself is left untouched for one release so the previous
-- image still runs after a rollback; a follow-up drops it (migration rule 2).
--   down, posted      -> open incident, `detected`, `post_ok`
--   down, not posted  -> open incident, `detected` (owed, same client_id Catenary dedups on)
--   up, post owed     -> resolved incident, `detected` already `post_ok` (it was replaced or sent;
--                        not re-sent), `resolved` owed
--   up, posted        -> nothing: the row only says the service is fine
-- Opening time is the row's `since`; the original message is the event's `detail`.
WITH legacy AS (
	SELECT gen_random_uuid() AS incident_id, gen_random_uuid() AS detected_client_id, a.*
	FROM "alert_state" a
	WHERE a."down" OR a."posted_at" IS NULL
), opened AS (
	INSERT INTO "incidents" ("id", "subject", "signal", "state", "opened_at", "resolved_at")
	SELECT incident_id, subject, 'migrated',
		CASE WHEN "down" THEN 'detected' ELSE 'resolved' END,
		"since",
		CASE WHEN "down" THEN NULL ELSE "since" END
	FROM legacy
	RETURNING "id"
)
INSERT INTO "incident_events" ("incident_id", "ts", "kind", "client_id", "detail")
SELECT incident_id, "since", 'detected',
	CASE WHEN "down" THEN client_id ELSE detected_client_id END,
	CASE WHEN "down" THEN left(message, 1000) ELSE 'migrated from alert_state: the failure was not recorded' END
FROM legacy
UNION ALL
SELECT incident_id, posted_at, 'post_ok', client_id, 'migrated from alert_state'
FROM legacy WHERE "down" AND posted_at IS NOT NULL
UNION ALL
SELECT incident_id, "since", 'post_ok', detected_client_id, 'migrated from alert_state: not re-sent'
FROM legacy WHERE NOT "down"
UNION ALL
SELECT incident_id, "since", 'resolved', client_id, left(message, 1000)
FROM legacy WHERE NOT "down"
ORDER BY 2, 3;
