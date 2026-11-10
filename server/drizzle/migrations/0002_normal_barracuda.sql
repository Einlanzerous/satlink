-- SATL-21: collector_state, a collector's own bookkeeping (a log reader's position). One new table,
-- nothing else: additive, no backfill, the only constraint is the primary key.
CREATE TABLE "collector_state" (
	"collector" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "collector_state_collector_key_pk" PRIMARY KEY("collector","key")
);
