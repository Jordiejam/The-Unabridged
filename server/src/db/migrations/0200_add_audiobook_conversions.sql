CREATE TABLE "audiobook_conversion_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" integer NOT NULL,
	"user_id" integer,
	"output_file_id" integer,
	"output_public_id" uuid,
	"output_duration_seconds" integer,
	"status" varchar(12) DEFAULT 'queued' NOT NULL,
	"phase" varchar(12),
	"percent" smallint,
	"method" varchar(10) NOT NULL,
	"bitrate_kbps" integer NOT NULL,
	"channels" smallint NOT NULL,
	"cancel_requested" timestamp with time zone,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"error_code" varchar(40),
	"tracks" jsonb,
	"archive_path" varchar(4096),
	"moves" jsonb,
	"restored_at" timestamp with time zone,
	"originals_deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audiobook_conversion_jobs_status_chk" CHECK ("audiobook_conversion_jobs"."status" in ('queued', 'processing', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "audiobook_conversion_jobs_method_chk" CHECK ("audiobook_conversion_jobs"."method" in ('copy', 'encode')),
	CONSTRAINT "audiobook_conversion_jobs_percent_chk" CHECK ("audiobook_conversion_jobs"."percent" is null or "audiobook_conversion_jobs"."percent" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "audiobook_conversion_jobs" ADD CONSTRAINT "audiobook_conversion_jobs_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_conversion_jobs" ADD CONSTRAINT "audiobook_conversion_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_conversion_jobs" ADD CONSTRAINT "audiobook_conversion_jobs_output_file_id_book_files_id_fk" FOREIGN KEY ("output_file_id") REFERENCES "public"."book_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audiobook_conversion_jobs_active_book_uidx" ON "audiobook_conversion_jobs" USING btree ("book_id") WHERE "audiobook_conversion_jobs"."status" in ('queued', 'processing');--> statement-breakpoint
CREATE INDEX "audiobook_conversion_jobs_book_created_idx" ON "audiobook_conversion_jobs" USING btree ("book_id","created_at");--> statement-breakpoint
CREATE INDEX "audiobook_conversion_jobs_user_idx" ON "audiobook_conversion_jobs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "audiobook_conversion_jobs_output_file_idx" ON "audiobook_conversion_jobs" USING btree ("output_file_id");--> statement-breakpoint
CREATE INDEX "audiobook_conversion_jobs_status_created_idx" ON "audiobook_conversion_jobs" USING btree ("status","created_at");