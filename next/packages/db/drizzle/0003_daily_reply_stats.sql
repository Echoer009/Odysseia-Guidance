CREATE TABLE "games"."daily_reply_stats" (
	"stat_date" date PRIMARY KEY NOT NULL,
	"reply_count" integer DEFAULT 0 NOT NULL
);
