import { worldFeature } from "./world.ts";
import { createOllamaEmbedder, loadConfig, logger } from "@bg/core";
import {
  createActivityIntentRepo,
  createAffectionRepo,
  createChatGateRepo,
  createContentFilterRepo,
  createCooldownRepo,
  createDb,
  createMemoryWriter,
  createWarmupRepo,
  createPromptRepo,
  createReplyStatsRepo,
  createScopeInstructionEditor,
  createScopeInstructionRepo,
  createSettingsRepo,
  createUserContextRepo,
} from "@bg/db";
import {
  DEFAULT_IDENTITY,
  applyIdentity,
  builtinPersonaPrompt,
  createGateway,
  createReplyEngine,
  createTextGenerator,
  normalizeEmojisForModel,
  replaceEmojis,
} from "@bg/agent";
import {
  DEFAULT_REVIEW_SETTINGS,
  createAdmin,
  createReview,
  createSubmissions,
  type ReviewSettings,
} from "@bg/admin";
import { createEconomy } from "@bg/economy";
import { createPlay } from "@bg/play";
import { createFestivalService } from "@bg/festival";
import {
  createGatherContextTool,
  createGetUserProfileTool,
  createGetYearlySummaryTool,
  createIssueUserWarningTool,
  createManageMemoryTool,
  createParadeLexical,
  createReadWebpageTool,
  createRedEnvelopeComponent,
  createSearchTool,
  createSpringFestivalRedEnvelopeTool,
  createSummarizeChannelTool,
  searchWorldBook,
  createTarotReadingTool,
  createToolFactory,
  createWebSearchTool,
  GATHER_CONTEXT_TOOL_NAME,
  GET_USER_PROFILE_TOOL_NAME,
  GET_YEARLY_SUMMARY_TOOL_NAME,
  ISSUE_USER_WARNING_TOOL_NAME,
  MANAGE_MEMORY_TOOL_NAME,
  READ_WEBPAGE_TOOL_NAME,
  SEARCH_TOOL_NAME,
  SPRING_FESTIVAL_RED_ENVELOPE_TOOL_NAME,
  SUMMARIZE_CHANNEL_TOOL_NAME,
  TAROT_READING_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
} from "@bg/tools";
import { createForumIndexer } from "@bg/indexer";
import { createDiscordPort } from "./adapters/discord-port.ts";
import { attachForumIndexer } from "./adapters/forum-events.ts";
import { createBot, DEFAULT_DM_THRESHOLD, DEFAULT_REPLY_DELAY_SECONDS } from "./bot.ts";
import { createContentFilter } from "./chat-features/content-filter.ts";
import { createMuteVote, MUTE_VOTE_CONFIG, type MuteVoteConfig } from "./chat-features/mute-vote.ts";
import { createBlacklistCommands } from "./chat-features/blacklist-commands.ts";
import {
  createActivityLauncher,
  createGuidanceWelcome,
  DIARY_SPEC,
  GUIDANCE_SPEC,
} from "./chat-features/launchers.ts";
import { createRewards } from "./chat-features/rewards.ts";
import { createPlayCommands } from "./chat-features/play-commands.ts";
import { createReviewVote } from "./chat-features/review-vote.ts";
import { createPanelContextFactory } from "./panel/context.ts";
import { createPages, PANEL_ENTRIES } from "./panel/pages/index.ts";
import { createPanel } from "./panel/panel.ts";
import { createWarmup } from "./chat-features/warmup.ts";
import { createScheduler } from "./scheduler.ts";

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const settings = createSettingsRepo(db);
const { models, model } = createGateway(config);

// 这三项旧系统运行时可改；新版先在启动时读取，管理面板迁移后再做热更新。
const replyDelay = await settings.getGlobal("reply_delay_seconds");
const dmThreshold = await settings.getOverride<number>("reply.dm_threshold");
const unrestricted = await settings.getOverride<(string | number)[]>("channels.unrestricted_ids");

const embedder = createOllamaEmbedder(config);
const lexical = createParadeLexical(db);
const gate = createChatGateRepo(db);
const prompts = createPromptRepo(db, builtinPersonaPrompt);
const users = createUserContextRepo(db, {
  recentChatCutoffAt: config.CONTEXT_CUTOFF_AT,
});
const festivals = createFestivalService({ db });
const affection = createAffectionRepo(db);
const replyStats = createReplyStatsRepo(db);
const memory = createMemoryWriter({
  db,
  embedder,
  botName: DEFAULT_IDENTITY.botName,
  normalizeEmojis: normalizeEmojisForModel,
});
const unrestrictedChannelIds =
  unrestricted !== undefined ? unrestricted.map(String) : config.UNRESTRICTED_CHANNEL_IDS;
const generator = createTextGenerator({ models, model });
/** 面板要在 bot 建好前拿到工具名单；工具实例依赖 bot.client，只能之后再建。 */
const TOOL_NAMES = [
  SEARCH_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
  READ_WEBPAGE_TOOL_NAME,
  GET_USER_PROFILE_TOOL_NAME,
  ISSUE_USER_WARNING_TOOL_NAME,
  MANAGE_MEMORY_TOOL_NAME,
  GATHER_CONTEXT_TOOL_NAME,
  TAROT_READING_TOOL_NAME,
  SUMMARIZE_CHANNEL_TOOL_NAME,
  GET_YEARLY_SUMMARY_TOOL_NAME,
  SPRING_FESTIVAL_RED_ENVELOPE_TOOL_NAME,
] as const;

/** 一次性生成（暖贴、投喂、忏悔）用的人设：默认人设 + 当前节日段落。 */
async function festivalPersona(): Promise<{ prompt: string; emoji?: Record<string, string[]> }> {
  const [base, festival] = await Promise.all([
    prompts.getPersonaPrompt("default", model.id),
    festivals.current(new Date()),
  ]);
  const prompt = applyIdentity(base, DEFAULT_IDENTITY);
  return festival ? { prompt: `${prompt}\n\n${festival.promptBlock}`, emoji: festival.emoji } : { prompt };
}

const economy = createEconomy({ db, identity: DEFAULT_IDENTITY });
const reviewSettings = (await settings.getOverride<ReviewSettings>("review.config")) ?? DEFAULT_REVIEW_SETTINGS;
const review = createReview({ db, embedder, settings: reviewSettings, economy });
const play = createPlay({
  db,
  embedder,
  generator,
  persona: festivalPersona,
  async responseImage(kind, now) {
    const { festival, faction } = await festivals.status(now);
    const images = faction?.responseImages ?? festival?.responseImages;
    return kind === "feeding" ? images?.feeding : images?.confession;
  },
  identity: DEFAULT_IDENTITY,
});
const admin = createAdmin({ db, embedder });
const intents = createActivityIntentRepo(db);
const panelContext = createPanelContextFactory({
  developerIds: config.DEVELOPER_USER_IDS,
  adminRoleIds: config.ADMIN_ROLE_IDS,
});

// 暖贴/内容过滤要用 bot 内部的 client，bot 建好后才能创建；事件只会在 start 之后到达。
let warmup!: ReturnType<typeof createWarmup>;
let filter!: ReturnType<typeof createContentFilter>;
const warmupRepo = createWarmupRepo(db);
const webDeps = {
  apiKey: config.DEEPSEEK_SEARCH_API_KEY,
  baseUrl: config.DEEPSEEK_SEARCH_API_BASE,
  fetch,
};
const guidanceLauncher = createActivityLauncher({
  settings,
  setIntent: intents.set,
  spec: GUIDANCE_SPEC(DEFAULT_IDENTITY.botName, config.GUIDANCE_CHANNEL_ID),
});
const diaryLauncher = createActivityLauncher({
  settings,
  setIntent: intents.set,
  spec: DIARY_SPEC(DEFAULT_IDENTITY.botName, config.DIARY_CHANNEL_ID),
});
const rewards = createRewards({ economy, guildIds: config.COIN_REWARD_GUILD_IDS });

const bot = createBot({
  config,
  gate,
  cooldowns: createCooldownRepo(db),
  engine: createReplyEngine({
    models,
    model,
    prompts,
    scopes: createScopeInstructionRepo(db),
    users,
    festival: festivals,
    // DiscordPort 依赖 bot 内部的 client，工具工厂在 bot 建好后才有；回复时 tools 早已就绪。
    tools: (input) => tools(input),
    identity: DEFAULT_IDENTITY,
    contextCutoffAt: config.CONTEXT_CUTOFF_AT,
  }),
  features: [
    worldFeature(intents),
    { name: "red_envelope", components: [createRedEnvelopeComponent({ db })] },
    { name: "review_vote", onReactionAdd: (reaction, user) => reviewVote.feature.onReactionAdd(reaction, user) },
    createPanel({
      entries: PANEL_ENTRIES,
      accent: 0x49989a,
      context: panelContext,
      pages: createPages({
        economy,
        play,
        admin,
        submissions: createSubmissions({ db, embedder, economy, settings: reviewSettings }),
        review,
        festivals,
        instructions: createScopeInstructionEditor(db),
        identity: DEFAULT_IDENTITY,
        setIntent: intents.set,
        toolNames: TOOL_NAMES,
        postReview: (pendingId, channelId, post) => reviewVote.post(pendingId, channelId, post),
      }),
    }),
    createPlayCommands({
      play,
      festivals,
      context: panelContext,
      setIntent: intents.set,
      async renderEmoji(text, now) {
        return replaceEmojis(text, (await festivals.current(now))?.emoji);
      },
      currencyName: DEFAULT_IDENTITY.currencyName,
      unrestrictedChannelIds,
    }),
    createBlacklistCommands({ admin, developerIds: config.DEVELOPER_USER_IDS }),
    guidanceLauncher.feature,
    diaryLauncher.feature,
    createGuidanceWelcome({
      triggerRoleId: config.GUIDANCE_TRIGGER_ROLE_ID,
      delayMs: config.GUIDANCE_DM_DELAY_SECONDS * 1000,
      jumpUrl: guidanceLauncher.jumpUrl,
      botName: DEFAULT_IDENTITY.botName,
    }),
    rewards.feature,
    { name: "warmup", components: [{ customIdPrefix: "warmup:", execute: (i) => warmup.component.execute(i) }] },
    { name: "content_filter", components: [{ customIdPrefix: "filter:", execute: (i) => filter.component.execute(i) }] },
    createMuteVote({
      repo: gate,
      unrestrictedChannelIds,
      getConfig: async () => ({
        ...MUTE_VOTE_CONFIG,
        ...(await settings.getOverride<Partial<MuteVoteConfig>>("mute.vote_config")),
      }),
    }),
  ],
  onGuildMessage: (message) => filter.checkUserMessage(message),
  async onThreadCreate(thread) {
    await Promise.all([warmup.onThreadCreate(thread), rewards.onThreadCreate(thread)]);
  },
  async onReplySent(message, text) {
    const now = new Date();
    await Promise.all([
      filter.checkReply(message, text),
      affection.onChat(message.author.id, now),
      memory.record(message.author.id, message.cleanContent, text, now),
      replyStats.record(now),
    ]);
  },
  outbound: {
    replyDelaySeconds: replyDelay === undefined ? DEFAULT_REPLY_DELAY_SECONDS : Math.max(0, Number(replyDelay)),
    dmThreshold: dmThreshold ?? DEFAULT_DM_THRESHOLD,
    unrestrictedChannelIds,
  },
});

const discord = createDiscordPort(bot.client);
const toolDeps = { db, discord };
const toolBuilders = {
  [SEARCH_TOOL_NAME]: createSearchTool({ ...toolDeps, embedder, lexical }),
  [WEB_SEARCH_TOOL_NAME]: createWebSearchTool(webDeps),
  [READ_WEBPAGE_TOOL_NAME]: createReadWebpageTool(webDeps),
  [GET_USER_PROFILE_TOOL_NAME]: createGetUserProfileTool(toolDeps),
  [ISSUE_USER_WARNING_TOOL_NAME]: createIssueUserWarningTool(toolDeps),
  [MANAGE_MEMORY_TOOL_NAME]: createManageMemoryTool({ db }),
  [GATHER_CONTEXT_TOOL_NAME]: createGatherContextTool({ db }),
  [TAROT_READING_TOOL_NAME]: createTarotReadingTool(toolDeps),
  [SUMMARIZE_CHANNEL_TOOL_NAME]: createSummarizeChannelTool(toolDeps),
  [GET_YEARLY_SUMMARY_TOOL_NAME]: createGetYearlySummaryTool(toolDeps),
  [SPRING_FESTIVAL_RED_ENVELOPE_TOOL_NAME]: createSpringFestivalRedEnvelopeTool(toolDeps),
} satisfies Record<(typeof TOOL_NAMES)[number], unknown>;
const tools = createToolFactory({ db, disabledByEnv: config.DISABLED_TOOLS, builders: toolBuilders });
const reviewVote = createReviewVote({ review, client: bot.client });

warmup = createWarmup({
  repo: warmupRepo,
  generator,
  persona: festivalPersona,
  searchWorldBook: async (query) => (await searchWorldBook({ db, embedder, lexical }, query)).text,
  users,
  client: bot.client,
  // 旧 THREAD_COMMENTOR_CONFIG.INITIAL_DELAY_SECONDS
  delayMs: 600_000,
  botName: DEFAULT_IDENTITY.botName,
});
filter = createContentFilter({
  repo: createContentFilterRepo(db),
  client: bot.client,
  developerIds: config.DEVELOPER_USER_IDS,
});

const scheduler = createScheduler();
scheduler.daily(0, { name: "好感度每日浮动", run: () => affection.applyDailyFluctuation() });
scheduler.every(3_600_000, { name: "节日结算", run: (now) => festivals.settleDue(now) });
scheduler.every(60_000, { name: "投稿审核到期", run: (now) => reviewVote.expire(now) });

const backfill = new AbortController();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    logger.info({ signal }, "收到退出信号");
    backfill.abort();
    scheduler.stop();
    void bot.stop().then(() => process.exit(0));
  });
}

await bot.start();
logger.info({ user: bot.client.user?.tag }, "小类已上线");

const guildIds =
  config.GUILD_ALLOWLIST.length > 0 ? config.GUILD_ALLOWLIST : [...bot.client.guilds.cache.keys()];
const forumGuildIds =
  config.FORUM_INDEX_GUILD_IDS.length > 0 ? config.FORUM_INDEX_GUILD_IDS : guildIds;
const indexer = createForumIndexer(
  {
    db,
    discord,
    embedder,
    guildIds: forumGuildIds,
    excludedForumIds: config.FORUM_INDEX_EXCLUDED_IDS,
  },
  { backfillDelayMs: config.FORUM_BACKFILL_DELAY_MS },
);
attachForumIndexer(bot.client, indexer, forumGuildIds);
if (config.FORUM_BACKFILL_ON_START) {
  indexer
    .runBackfill({ signal: backfill.signal })
    .then(() => logger.info("论坛旧帖补录完成"))
    .catch((error: unknown) => {
      if (!backfill.signal.aborted) logger.error({ err: error }, "论坛旧帖补录失败");
    });
}
