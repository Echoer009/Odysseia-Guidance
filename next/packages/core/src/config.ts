import { z } from "zod";

// 所有运行配置集中在这里；新增配置项在 schema 里追加，不要在各处直接读 process.env。
const csvIds = z
  .string()
  .default("")
  .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean));

const envSchema = z.object({
  DISCORD_TOKEN: z.string().min(1),
  /** 只处理这些服务器的事件；空 = 全部 */
  GUILD_ALLOWLIST: csvIds,
  DEVELOPER_USER_IDS: csvIds,
  ADMIN_ROLE_IDS: csvIds,

  DATABASE_URL: z.string().url(),

  /** OpenAI 兼容网关（new-api） */
  LLM_BASE_URL: z.string().url(),
  LLM_API_KEY: z.string().min(1),
  /** 默认对话模型 id（网关里的模型名） */
  LLM_CHAT_MODEL: z.string().min(1),
  LLM_CONTEXT_WINDOW: z.coerce.number().int().positive().default(128_000),
  LLM_MAX_TOKENS: z.coerce.number().int().positive().default(8_192),
  LLM_TEMPERATURE: z.coerce.number().min(0).max(2).default(1.0),
  LLM_TOP_P: z.coerce.number().gt(0).max(1).default(0.95),
  /** 传给网关的 reasoning_effort（如 low / medium / high）；留空表示不传 */
  LLM_REASONING_EFFORT: z.string().default("low"),

  OLLAMA_BASE_URL: z.string().url().default("http://ollama:11434"),
  EMBEDDING_MODEL: z.string().default("qwen3-embedding:0.6b"),

  /** 联网搜索/读网页（DeepSeek 搜索接口）；为空则不提供这两个工具 */
  DEEPSEEK_SEARCH_API_KEY: z.string().default(""),
  DEEPSEEK_SEARCH_API_BASE: z.string().url().default("https://api.deepseek.com"),
  /** 豁免长消息转私信/禁言投票/公开回复的频道 ID */
  UNRESTRICTED_CHANNEL_IDS: csvIds,
  /** 全局禁用的工具名，与数据库 disabled_tools 取并集 */
  DISABLED_TOOLS: csvIds,
  /** 只索引这些服务器的论坛；为空时回退到 GUILD_ALLOWLIST（都为空则全部服务器） */
  FORUM_INDEX_GUILD_IDS: csvIds,
  /** 不建索引的论坛频道 */
  FORUM_INDEX_EXCLUDED_IDS: csvIds,
  /** 启动后在后台补录旧帖；断点续跑，已处理的帖子不发请求 */
  FORUM_BACKFILL_ON_START: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /** 后台补录限速：每批次搜索/拉帖之间的等待毫秒数，避免触发 Discord API 限制 */
  FORUM_BACKFILL_DELAY_MS: z.coerce.number().int().nonnegative().default(2_000),

  /** 在这些服务器发新帖奖励类脑币 */
  COIN_REWARD_GUILD_IDS: csvIds,

  /** 新人引导：拿到该身份组后延迟私信，引导去引导频道的常驻消息 */
  GUIDANCE_TRIGGER_ROLE_ID: z.string().default(""),
  GUIDANCE_CHANNEL_ID: z.string().default(""),
  GUIDANCE_DM_DELAY_SECONDS: z.coerce.number().int().nonnegative().default(30),
  /** 日记常驻按钮所在频道 */
  DIARY_CHANNEL_ID: z.string().default(""),

  /** 频道历史条数 */
  CHANNEL_HISTORY_LIMIT: z.coerce.number().int().positive().default(35),
  /** 上下文截断时间（ISO 8601）：早于该时间的小类旧回复不喂给模型，用于调参后避免旧风格污染；留空不截断 */
  CONTEXT_CUTOFF_AT: z
    .string()
    .default("")
    .transform((value, ctx) => {
      const trimmed = value.trim();
      if (!trimmed) return undefined;
      const ms = Date.parse(trimmed);
      if (Number.isNaN(ms)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "CONTEXT_CUTOFF_AT 必须是合法的 ISO 时间戳",
        });
        return z.NEVER;
      }
      return new Date(ms);
    }),
  /** bot 同时处理的回复数上限（全局） */
  BOT_MAX_CONCURRENT: z.coerce.number().int().positive().default(5),
  /** 同一频道内同时处理的回复数上限 */
  BOT_MAX_PER_CHANNEL: z.coerce.number().int().positive().default(2),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  return envSchema.parse(env);
}

/** 小应用后端（apps/web）：与 bot 共用数据库，不需要 LLM。 */
const webEnvSchema = z.object({
  DATABASE_URL: z.string().url(),
  /** 查服务器昵称、头像用的 bot token */
  DISCORD_TOKEN: z.string().min(1),
  /** Activity 的 OAuth 应用；旧环境变量名沿用 VITE_ 前缀，前端构建也读它 */
  VITE_DISCORD_CLIENT_ID: z.string().min(1),
  DISCORD_CLIENT_SECRET: z.string().min(1),
  /** 查昵称的服务器 */
  GUILD_ID: z.string().min(1),
  /** 各小应用前端构建产物的根目录，下面按应用名分子目录 */
  WEB_DIST_DIR: z.string().min(1),
  /** 合影墙的背景图、禁区、头像缓存所在目录（可写） */
  PHOTO_DATA_DIR: z.string().min(1),
  PHOTO_ADMIN_IDS: csvIds,
  /** 管理后台会话签名密钥；未设置时管理后台不启动 */
  ADMIN_SESSION_SECRET: z.string().default(""),
  /** 管理后台对外基址（如 https://echonion.org/admin）；未设则按请求头推算 */
  ADMIN_PUBLIC_BASE_URL: z.string().default(""),
  /** 管理后台 OAuth client id；未设则回退 VITE_DISCORD_CLIENT_ID */
  ADMIN_DISCORD_CLIENT_ID: z.string().default(""),
  DEVELOPER_USER_IDS: csvIds,
  ADMIN_ROLE_IDS: csvIds,
  /** 公开法律页目录（terms-of-service.html / privacy-policy.html）；可空 */
  LEGAL_DIR: z.string().default(""),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
});

export type WebConfig = z.infer<typeof webEnvSchema>;

export function loadWebConfig(env: Record<string, string | undefined> = process.env): WebConfig {
  return webEnvSchema.parse(env);
}
