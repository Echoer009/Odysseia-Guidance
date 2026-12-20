CREATE TABLE "users"."member_turns" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat"."festival_state" (
	"festival_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean,
	"forced_phase_id" text,
	"forced_faction_id" text,
	"winner_faction_id" text,
	"settled_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."festival_contributions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"festival_id" text NOT NULL,
	"faction_id" text NOT NULL,
	"user_id" text NOT NULL,
	"item_id" text NOT NULL,
	"points" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "member_turns_user_id_idx" ON "users"."member_turns" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "festival_contributions_faction_idx" ON "games"."festival_contributions" USING btree ("festival_id","faction_id");