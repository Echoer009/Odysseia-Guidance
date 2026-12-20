CREATE TABLE "chat"."yearly_summary_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "yearly_summary_log_user_year_idx" ON "chat"."yearly_summary_log" USING btree ("user_id","year");