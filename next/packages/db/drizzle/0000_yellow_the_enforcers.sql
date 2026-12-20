CREATE SCHEMA "users";
--> statement-breakpoint
CREATE SCHEMA "economy";
--> statement-breakpoint
CREATE SCHEMA "chat";
--> statement-breakpoint
CREATE SCHEMA "knowledge";
--> statement-breakpoint
CREATE SCHEMA "forum";
--> statement-breakpoint
CREATE SCHEMA "games";
--> statement-breakpoint
CREATE SCHEMA "admin";
--> statement-breakpoint
CREATE TABLE "users"."activity_intents" (
	"user_id" text PRIMARY KEY NOT NULL,
	"intent" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users"."affection" (
	"user_id" text PRIMARY KEY NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"daily_gain" integer DEFAULT 0 NOT NULL,
	"last_update_date" date,
	"last_interaction_date" date,
	"last_gift_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users"."blacklists" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"guild_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users"."command_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"enabled_commands" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users"."memory_notes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"category" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users"."persona_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"style" text DEFAULT 'default' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users"."thread_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"blocks_thread_replies" boolean DEFAULT false NOT NULL,
	"cooldown_seconds" integer,
	"cooldown_duration" integer,
	"cooldown_limit" integer,
	"warmup_enabled" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users"."tool_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"enabled_tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users"."warnings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"guild_id" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy"."balances" (
	"user_id" text PRIMARY KEY NOT NULL,
	"balance" bigint DEFAULT 0 NOT NULL,
	"last_daily_message_date" text,
	"last_red_envelope_date" text,
	"coffee_effect_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy"."interaction_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"type" text NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy"."inventory" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"item_id" bigint NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy"."loans" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "economy"."shop_items" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"price" bigint NOT NULL,
	"category" text NOT NULL,
	"target" text DEFAULT 'self' NOT NULL,
	"effect_id" text,
	"cg_url" jsonb,
	"available" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_items_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "economy"."transactions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat"."channel_settings" (
	"guild_id" text NOT NULL,
	"entity_id" text NOT NULL,
	"entity_type" text NOT NULL,
	"chat_enabled" boolean,
	"cooldown_seconds" integer,
	"cooldown_duration" integer,
	"cooldown_limit" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_settings_guild_id_entity_id_pk" PRIMARY KEY("guild_id","entity_id")
);
--> statement-breakpoint
CREATE TABLE "chat"."config_overrides" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat"."conversation_blocks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"discord_id" text NOT NULL,
	"conversation_text" text NOT NULL,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"embedding" halfvec(1024),
	"summarized" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat"."cooldown_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat"."cooldown_state" (
	"user_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"last_message_at" timestamp with time zone NOT NULL,
	CONSTRAINT "cooldown_state_user_id_channel_id_pk" PRIMARY KEY("user_id","channel_id")
);
--> statement-breakpoint
CREATE TABLE "chat"."global_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat"."guild_settings" (
	"guild_id" text PRIMARY KEY NOT NULL,
	"chat_enabled" boolean DEFAULT true NOT NULL,
	"warmup_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat"."muted_channels" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"muted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"muted_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "chat"."scope_instructions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" text NOT NULL,
	"content" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat"."tutorial_thread_settings" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"search_mode" text DEFAULT 'ISOLATED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat"."warmup_channels" (
	"guild_id" text NOT NULL,
	"channel_id" text NOT NULL,
	CONSTRAINT "warmup_channels_guild_id_channel_id_pk" PRIMARY KEY("guild_id","channel_id")
);
--> statement-breakpoint
CREATE TABLE "knowledge"."chunks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"document_id" bigint NOT NULL,
	"chunk_index" integer NOT NULL,
	"text" text NOT NULL,
	"embedding" halfvec(1024),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge"."documents" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"guild_id" text,
	"channel_id" text,
	"thread_id" text,
	"author_id" text,
	"title" text,
	"content" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge"."pending_submissions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"entry_type" text NOT NULL,
	"data" jsonb NOT NULL,
	"message_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"guild_id" text NOT NULL,
	"proposer_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forum"."backfill_status" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"oldest_known_timestamp" timestamp with time zone,
	"is_complete" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forum"."processed_threads" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."ab_arms" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"experiment_id" bigint NOT NULL,
	"label" text NOT NULL,
	"model_full_id" text NOT NULL,
	"traffic_percent" integer DEFAULT 10 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."ab_experiments" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"note" text,
	"enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."ab_feedback" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"reply_id" bigint NOT NULL,
	"user_id" text NOT NULL,
	"reasons" jsonb,
	"free_text" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."ab_routed_replies" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"experiment_id" bigint NOT NULL,
	"arm_id" bigint NOT NULL,
	"message_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"guild_id" text,
	"trigger_user_id" text NOT NULL,
	"question_text" text NOT NULL,
	"reply_text" text NOT NULL,
	"model_full_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."ab_votes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"reply_id" bigint NOT NULL,
	"voter_id" text NOT NULL,
	"vote" smallint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."blackjack_daily_stats" (
	"stat_date" date PRIMARY KEY NOT NULL,
	"net_win_loss" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."blackjack_games" (
	"user_id" text PRIMARY KEY NOT NULL,
	"bet_amount" integer NOT NULL,
	"game_state" jsonb NOT NULL,
	"deck" jsonb,
	"player_hand" jsonb,
	"dealer_hand" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."daily_stats" (
	"stat_date" date PRIMARY KEY NOT NULL,
	"issue_user_warning_count" integer DEFAULT 0 NOT NULL,
	"confession_count" integer DEFAULT 0 NOT NULL,
	"feeding_count" integer DEFAULT 0 NOT NULL,
	"tarot_reading_count" integer DEFAULT 0 NOT NULL,
	"forum_search_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."daily_warning_stats" (
	"stat_date" date PRIMARY KEY NOT NULL,
	"issue_user_warning_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."guidance_progress" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"guild_id" text NOT NULL,
	"status" text NOT NULL,
	"guidance_stage" text,
	"selected_tags" jsonb,
	"generated_path" jsonb,
	"completed_path" jsonb,
	"current_step" integer,
	"remaining_path" jsonb
);
--> statement-breakpoint
CREATE TABLE "games"."photo_entries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"display_name" text NOT NULL,
	"blessing" text NOT NULL,
	"x_ratio" real NOT NULL,
	"y_ratio" real NOT NULL,
	"scale" real DEFAULT 1 NOT NULL,
	"avatar_path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."riddle_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"riddle_id" text NOT NULL,
	"solved" boolean DEFAULT false NOT NULL,
	"coins_delta" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."riddle_states" (
	"user_id" text PRIMARY KEY NOT NULL,
	"current_riddle_id" text,
	"wrong_count" integer DEFAULT 0 NOT NULL,
	"streak" integer DEFAULT 0 NOT NULL,
	"daily_count" integer DEFAULT 0 NOT NULL,
	"daily_date" text DEFAULT '' NOT NULL,
	"total_solved" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."work_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"reward_range_min" integer NOT NULL,
	"reward_range_max" integer NOT NULL,
	"good_event_description" text,
	"good_event_modifier" real,
	"bad_event_description" text,
	"bad_event_modifier" real,
	"enabled" boolean DEFAULT true NOT NULL,
	"custom_event_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games"."work_status" (
	"user_id" text PRIMARY KEY NOT NULL,
	"last_work_timestamp" timestamp with time zone,
	"consecutive_work_days" integer DEFAULT 0 NOT NULL,
	"last_streak_date" date,
	"last_sell_body_timestamp" timestamp with time zone,
	"work_count_today" integer DEFAULT 0 NOT NULL,
	"sell_body_count_today" integer DEFAULT 0 NOT NULL,
	"last_count_date" date,
	"total_sell_body_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin"."audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text DEFAULT '' NOT NULL,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin"."content_filter_keywords" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"keyword" text NOT NULL,
	"ignored" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "economy"."inventory" ADD CONSTRAINT "inventory_item_id_shop_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "economy"."shop_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."chunks" ADD CONSTRAINT "chunks_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "knowledge"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "affection_points_idx" ON "users"."affection" USING btree ("points");--> statement-breakpoint
CREATE UNIQUE INDEX "blacklists_global_user_idx" ON "users"."blacklists" USING btree ("user_id") WHERE "users"."blacklists"."guild_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "blacklists_guild_user_idx" ON "users"."blacklists" USING btree ("guild_id","user_id") WHERE "users"."blacklists"."guild_id" is not null;--> statement-breakpoint
CREATE INDEX "blacklists_expires_idx" ON "users"."blacklists" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "memory_notes_user_category_idx" ON "users"."memory_notes" USING btree ("user_id","category","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "warnings_user_guild_idx" ON "users"."warnings" USING btree ("user_id","guild_id");--> statement-breakpoint
CREATE INDEX "interaction_logs_user_type_idx" ON "economy"."interaction_logs" USING btree ("user_id","type");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_user_item_idx" ON "economy"."inventory" USING btree ("user_id","item_id");--> statement-breakpoint
CREATE INDEX "loans_user_idx" ON "economy"."loans" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "shop_items_category_idx" ON "economy"."shop_items" USING btree ("category");--> statement-breakpoint
CREATE INDEX "transactions_user_idx" ON "economy"."transactions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "transactions_timestamp_idx" ON "economy"."transactions" USING btree ("timestamp");--> statement-breakpoint
CREATE INDEX "conversation_blocks_discord_idx" ON "chat"."conversation_blocks" USING btree ("discord_id");--> statement-breakpoint
CREATE INDEX "conversation_blocks_start_idx" ON "chat"."conversation_blocks" USING btree ("start_time");--> statement-breakpoint
CREATE INDEX "conversation_blocks_embedding_hnsw" ON "chat"."conversation_blocks" USING hnsw ("embedding" halfvec_cosine_ops) WITH (m=16,ef_construction=64);--> statement-breakpoint
CREATE INDEX "cooldown_events_user_channel_time_idx" ON "chat"."cooldown_events" USING btree ("user_id","channel_id","occurred_at");--> statement-breakpoint
CREATE INDEX "scope_instructions_scope_idx" ON "chat"."scope_instructions" USING btree ("scope_type","scope_id","enabled");--> statement-breakpoint
CREATE INDEX "chunks_document_index_idx" ON "knowledge"."chunks" USING btree ("document_id","chunk_index");--> statement-breakpoint
CREATE INDEX "chunks_embedding_hnsw" ON "knowledge"."chunks" USING hnsw ("embedding" halfvec_cosine_ops) WITH (m=16,ef_construction=64);--> statement-breakpoint
CREATE UNIQUE INDEX "documents_kind_external_idx" ON "knowledge"."documents" USING btree ("kind","external_id");--> statement-breakpoint
CREATE INDEX "documents_kind_author_idx" ON "knowledge"."documents" USING btree ("kind","author_id");--> statement-breakpoint
CREATE INDEX "documents_kind_thread_idx" ON "knowledge"."documents" USING btree ("kind","thread_id");--> statement-breakpoint
CREATE INDEX "documents_kind_guild_channel_idx" ON "knowledge"."documents" USING btree ("kind","guild_id","channel_id");--> statement-breakpoint
CREATE INDEX "pending_submissions_status_idx" ON "knowledge"."pending_submissions" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "ab_arms_experiment_idx" ON "games"."ab_arms" USING btree ("experiment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ab_routed_replies_message_idx" ON "games"."ab_routed_replies" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ab_votes_reply_voter_idx" ON "games"."ab_votes" USING btree ("reply_id","voter_id");--> statement-breakpoint
CREATE UNIQUE INDEX "guidance_progress_user_guild_idx" ON "games"."guidance_progress" USING btree ("user_id","guild_id");--> statement-breakpoint
CREATE UNIQUE INDEX "photo_entries_user_idx" ON "games"."photo_entries" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "riddle_log_user_created_idx" ON "games"."riddle_log" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "work_events_type_idx" ON "games"."work_events" USING btree ("event_type","enabled");--> statement-breakpoint
CREATE UNIQUE INDEX "content_filter_keywords_keyword_idx" ON "admin"."content_filter_keywords" USING btree ("keyword");