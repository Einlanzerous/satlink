-- SATL-17: the sample store. Three new tables and their indexes, nothing else.
-- Five rules (docs/design.md): additive only; no destructive step; no backfill;
-- the CHECKs read one row's own columns (no subqueries); the indexes are built on
-- tables created in this same migration, so they are empty and a plain CREATE INDEX
-- takes no meaningful lock (no CONCURRENTLY needed).
CREATE TABLE "collector_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "collector_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"collector" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"samples_written" integer NOT NULL,
	CONSTRAINT "collector_runs_samples_written" CHECK ("collector_runs"."samples_written" >= 0),
	CONSTRAINT "collector_runs_status" CHECK ("collector_runs"."status" IN ('ok', 'unavailable', 'error')),
	CONSTRAINT "collector_runs_reason" CHECK ("collector_runs"."status" = 'ok' OR "collector_runs"."reason" IS NOT NULL),
	CONSTRAINT "collector_runs_unavailable_empty" CHECK ("collector_runs"."status" <> 'unavailable' OR "collector_runs"."samples_written" = 0)
);
--> statement-breakpoint
CREATE TABLE "hourly_rollups" (
	"subject" text NOT NULL,
	"metric" text NOT NULL,
	"hour_start" timestamp with time zone NOT NULL,
	"n" integer NOT NULL,
	"min_value" double precision NOT NULL,
	"max_value" double precision NOT NULL,
	"sum_value" double precision NOT NULL,
	"weighted_sum" double precision,
	"weight_sum" double precision,
	"weight_n" integer,
	CONSTRAINT "hourly_rollups_subject_metric_hour_start_pk" PRIMARY KEY("subject","metric","hour_start"),
	CONSTRAINT "hourly_rollups_n_positive" CHECK ("hourly_rollups"."n" > 0),
	CONSTRAINT "hourly_rollups_values" CHECK ("hourly_rollups"."min_value" BETWEEN -1e15 AND 1e15 AND "hourly_rollups"."max_value" BETWEEN -1e15 AND 1e15 AND "hourly_rollups"."sum_value" BETWEEN -1e30 AND 1e30),
	CONSTRAINT "hourly_rollups_weight_sum" CHECK ("hourly_rollups"."weight_sum" IS NULL OR "hourly_rollups"."weight_sum" >= 0),
	CONSTRAINT "hourly_rollups_weight_n" CHECK (coalesce("hourly_rollups"."weight_n", 0) <= "hourly_rollups"."n")
);
--> statement-breakpoint
CREATE TABLE "samples" (
	"subject" text NOT NULL,
	"metric" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"value" double precision NOT NULL,
	"labels" jsonb,
	CONSTRAINT "samples_subject_metric_ts_pk" PRIMARY KEY("subject","metric","ts"),
	CONSTRAINT "samples_value_range" CHECK ("samples"."value" BETWEEN -1e15 AND 1e15),
	CONSTRAINT "samples_requests_nonnegative" CHECK ("samples"."metric" <> 'requests' OR "samples"."value" >= 0)
);
--> statement-breakpoint
CREATE INDEX "collector_runs_collector_started_idx" ON "collector_runs" USING btree ("collector","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "samples_ts_brin_idx" ON "samples" USING brin ("ts");