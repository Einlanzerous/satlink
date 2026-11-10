CREATE TABLE "practice_cells" (
	"scan_id" bigint NOT NULL,
	"repo" text NOT NULL,
	"practice" text NOT NULL,
	"state" text NOT NULL,
	"evidence" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "practice_cells_scan_id_repo_practice_pk" PRIMARY KEY("scan_id","repo","practice"),
	CONSTRAINT "practice_cells_state" CHECK (state IN ('present', 'stale', 'missing', 'not_applicable', 'unreadable', 'not_defined', 'not_implemented')),
	CONSTRAINT "practice_cells_evidence_bounded" CHECK (char_length("practice_cells"."evidence") <= 300)
);
--> statement-breakpoint
CREATE TABLE "practice_scans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "practice_scans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"repos_total" integer NOT NULL,
	"repos_unreadable" integer NOT NULL,
	"present_cells" integer NOT NULL,
	"applicable_cells" integer NOT NULL,
	CONSTRAINT "practice_scans_status" CHECK (status IN ('ok', 'partial')),
	CONSTRAINT "practice_scans_counts" CHECK ("practice_scans"."repos_total" > 0 AND "practice_scans"."repos_unreadable" BETWEEN 0 AND "practice_scans"."repos_total" AND "practice_scans"."applicable_cells" > 0 AND "practice_scans"."present_cells" BETWEEN 0 AND "practice_scans"."applicable_cells"),
	CONSTRAINT "practice_scans_status_matches" CHECK (("practice_scans"."status" = 'partial') = ("practice_scans"."repos_unreadable" > 0)),
	CONSTRAINT "practice_scans_finished_after_start" CHECK ("practice_scans"."finished_at" >= "practice_scans"."started_at")
);
--> statement-breakpoint
ALTER TABLE "practice_cells" ADD CONSTRAINT "practice_cells_scan_id_practice_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."practice_scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "practice_scans_finished_idx" ON "practice_scans" USING btree ("finished_at" DESC NULLS LAST,"id" DESC NULLS LAST);