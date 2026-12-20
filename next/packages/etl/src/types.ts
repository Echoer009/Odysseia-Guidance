/** 旧库读取接口：生产实现连 PG/SQLite，测试用内存数组实现同一接口。 */
export type Row = Record<string, unknown>;

export type PgSource =
  | "user.user_affection"
  | "user.user_memory_notes"
  | "user.user_persona_preference"
  | "user.user_tool_settings"
  | "user.user_command_settings"
  | "user.user_warnings"
  | "economy.user_coins"
  | "economy.coin_loans"
  | "economy.interaction_logs"
  | "shop.shop_items"
  | "community.member_profiles"
  | "community.member_chunks"
  | "general_knowledge.knowledge_documents"
  | "general_knowledge.knowledge_chunks"
  | "tutorials.tutorial_documents"
  | "tutorials.knowledge_chunks"
  | "tutorials.thread_settings"
  | "forum.forum_threads"
  | "conversation.conversation_blocks"
  | "admin.audit_log"
  | "admin.config_overrides"
  | "content_filter.content_filter_keywords"
  | "ab_test.ab_experiments"
  | "ab_test.ab_arms"
  | "ab_test.ab_routed_replies"
  | "ab_test.ab_feedback"
  | "ab_test.ab_votes";

export type SqliteFile =
  | "chat.db"
  | "world_book.sqlite3"
  | "photo_wall.db"
  | "guidance.db";

export interface OldDataReader {
  readPg(source: PgSource): Promise<Row[]>;
  readSqlite(file: SqliteFile, table: string): Promise<Row[]>;
}
