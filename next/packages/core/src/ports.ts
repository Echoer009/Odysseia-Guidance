// 跨包契约：bot 只依赖这里的接口；db 实现数据类接口；agent 实现 ReplyEngine。
// 子任务只能追加新接口/新字段（可选字段），不得修改已有签名。

export type Snowflake = string;

export type ChannelKind = "text" | "thread" | "dm";

export interface ChannelRef {
  id: Snowflake;
  name: string;
  kind: ChannelKind;
  /** thread 的父频道（论坛或文字频道）；text 频道为 undefined */
  parentId?: Snowflake;
  /** 频道所在分类；thread 取父频道的分类 */
  categoryId?: Snowflake;
  nsfw: boolean;
}

export interface ThreadInfo {
  id: Snowflake;
  title: string;
  tags: string[];
  ownerId: Snowflake;
  ownerName: string;
  /** 首楼原文；取不到为 undefined */
  starterContent?: string;
}

export interface Author {
  id: Snowflake;
  displayName: string;
}

export interface ImageInput {
  /** base64，不带 data: 前缀 */
  data: string;
  mimeType: string;
}

export interface HistoryMessage {
  id: Snowflake;
  authorId: Snowflake;
  authorName: string;
  isBot: boolean;
  content: string;
  createdAt: Date;
  /** 被回复消息的作者名，用于渲染 “回复 xxx” */
  replyToName?: string;
}

// ---------- 门控 ----------

export interface CooldownPolicy {
  /** 固定冷却：两次触发最少间隔秒数 */
  seconds?: number;
  /** 频率冷却：durationSeconds 内最多 limit 次 */
  durationSeconds?: number;
  limit?: number;
}

export interface EffectiveChannelConfig {
  chatEnabled: boolean;
  cooldown: CooldownPolicy;
}

export interface ChatGateRepo {
  isChatGloballyEnabled(guildId: Snowflake): Promise<boolean>;
  /** 继承顺序：全局默认 → 分类 → 频道（thread 用父频道） */
  getEffectiveChannelConfig(guildId: Snowflake, channel: ChannelRef): Promise<EffectiveChannelConfig>;
  /** 帖主设置了个人冷却 → 该帖不受频道禁用影响（旧系统“通行许可”）；返回帖主个人冷却策略，没有则 undefined */
  getThreadOwnerCooldown(ownerId: Snowflake): Promise<CooldownPolicy | undefined>;
  /** 帖主选择了“不让小类在我帖子里回复” */
  ownerBlocksThreadReplies(ownerId: Snowflake): Promise<boolean>;
  isGloballyBlacklisted(userId: Snowflake, now: Date): Promise<boolean>;
  isBlacklisted(userId: Snowflake, guildId: Snowflake, now: Date): Promise<boolean>;
}

export interface CooldownRepo {
  /** 检查并在通过时立即记录本次触发（原子），返回是否放行 */
  tryAcquire(userId: Snowflake, channelId: Snowflake, policy: CooldownPolicy, now: Date): Promise<boolean>;
}

// ---------- 回复引擎 ----------

export interface ReplyInput {
  guildId?: Snowflake;
  guildName: string;
  channel: ChannelRef;
  thread?: ThreadInfo;
  author: Author;
  /** 已清洗的用户文本（去掉 @bot） */
  content: string;
  repliedContent?: string;
  images: ImageInput[];
  /** 当前消息之前的频道历史，时间正序 */
  history: HistoryMessage[];
  botUserId: Snowflake;
  now: Date;
}

export interface ReplyOutput {
  text: string;
  toolsCalled: string[];
  /** 每次 LLM 往返耗时（毫秒），用于定位回复慢在排队、上下文还是模型 */
  modelRounds: number[];
  /** 上下文组装 + 工具集准备耗时 */
  prepMs: number;
  promptTokens: number;
  /** 各工具累计执行耗时（毫秒） */
  toolMs: Record<string, number>;
  /** 单次超过 2 秒的工具调用，形如 search:13312 */
  slowTools: string[];
  /** 上下文组装耗时（毫秒） */
  assembleMs: number;
  /** agent 完整跑完（含工具往返）耗时（毫秒） */
  promptMs: number;
  /** 表情/文本后处理耗时（毫秒） */
  formatMs: number;
  /** 各轮 LLM 往返的起始偏移与耗时，用于定位 promptMs 里的空档 */
  roundTrace: unknown[];
  /** 实际发给 provider 的请求概要（消息数、工具数、字节数、采样参数） */
  requestPayload?: Record<string, unknown>;
  /** 首轮输出被判为乱码、已重试过一次 */
  retriedForGarbled?: boolean;
}

export interface ReplyEngine {
  reply(input: ReplyInput, signal?: AbortSignal): Promise<ReplyOutput>;
}

// ---------- 上下文数据（agent 读取，db 实现） ----------

export type ScopeType = "global" | "guild" | "channel" | "thread";

export interface ScopeInstruction {
  scopeType: ScopeType;
  scopeId: string;
  content: string;
}

export interface ScopeInstructionRepo {
  /** 按 global → guild → channel(含父频道、分类) → thread 顺序返回启用中的指令 */
  listFor(scopes: { guildId?: Snowflake; channelIds: Snowflake[]; threadId?: Snowflake }): Promise<ScopeInstruction[]>;
}

export interface AffectionStatus {
  level: number;
  points: number;
  levelName: string;
}

export interface UserContext {
  /** 社区名片（有名片才有记忆功能） */
  profile?: Record<string, string>;
  affection?: AffectionStatus;
  memoryNotes?: string;
  personaStyle: string;
  /** 与该用户最近的对话（有名片用户才有），时间正序 */
  recentChat: { role: "user" | "assistant"; text: string }[];
}

export interface UserContextRepo {
  load(userId: Snowflake): Promise<UserContext>;
}

export interface PromptRepo {
  /** 读取人设提示词：先查数据库覆盖，再回落到代码内置版本 */
  getPersonaPrompt(personaStyle: string, modelId: string): Promise<string>;
}

// ---------- Discord 能力（工具/索引使用，apps/bot 实现） ----------

export interface DiscordSearchHit {
  messageId: Snowflake;
  channelId: Snowflake;
  /** 消息所在帖子标题（在帖子里才有） */
  threadName?: string;
  authorId: Snowflake;
  authorName: string;
  content: string;
  createdAt: Date;
  url: string;
  /** 作者是 bot；索引器据此过滤 */
  isBot?: boolean;
  /** 本次搜索的总结果数，用于分页（不是单条消息的属性） */
  totalResults?: number;
}

export interface DiscordSearchQuery {
  content: string;
  /** 限定频道/帖子；不传 = 全服 */
  channelIds?: Snowflake[];
  authorIds?: Snowflake[];
  /** 只要置顶/带链接/带附件等，对应官方 has 参数 */
  has?: ("link" | "file" | "image" | "embed")[];
  pinned?: boolean;
  limit?: number;
  offset?: number;
  sortBy?: "relevance" | "timestamp";
  /** 只要这个时间之后的消息 */
  after?: Date;
}

/** 帖子内一条消息；回填补录按消息列表读取，避免搜索接口 25 条/页的限制。 */
export interface ThreadMessageHit {
  messageId: Snowflake;
  authorId: Snowflake;
  authorName: string;
  isBot: boolean;
  content: string;
  createdAt: Date;
  pinned: boolean;
  hasLink: boolean;
  hasAttachment: boolean;
}

export interface MemberInfo {
  id: Snowflake;
  displayName: string;
  username: string;
  avatarUrl: string;
  /** 不含 @everyone */
  roleNames: string[];
  joinedAt?: Date;
}

export interface ForumChannelInfo {
  id: Snowflake;
  guildId: Snowflake;
  name: string;
  categoryId?: Snowflake;
  categoryName?: string;
  nsfw: boolean;
}

export interface ForumThreadInfo {
  id: Snowflake;
  parentId: Snowflake;
  guildId: Snowflake;
  title: string;
  tags: string[];
  ownerId: Snowflake;
  createdAt: Date;
  archived: boolean;
  messageCount: number;
}

/**
 * 发送内容用 discord.js 的 MessageCreateOptions（unknown 以免 core 依赖 discord.js）；
 * 调用方自行构造，apps/bot 原样转交。
 */
export type DiscordPayload = unknown;

export interface DiscordPort {
  /** 官方消息搜索（guild 端点，总是带 include_nsfw） */
  searchMessages(guildId: Snowflake, query: DiscordSearchQuery): Promise<DiscordSearchHit[]>;
  /** 频道/帖子消息，时间正序 */
  fetchMessages(channelId: Snowflake, opts: { limit: number; before?: Snowflake; after?: Snowflake }): Promise<HistoryMessage[]>;
  /**
   * 帖子内消息，按新→旧返回；before 传上一页最后一条（最旧）的 id。
   * 用于回填补录：一次最多 100 条，比搜索接口的 25 条/页快得多。
   */
  fetchThreadMessages(threadId: Snowflake, opts?: { before?: Snowflake; limit?: number }): Promise<ThreadMessageHit[]>;
  fetchMember(guildId: Snowflake, userId: Snowflake): Promise<MemberInfo | undefined>;
  /** 私信；对方关闭私信返回 false */
  sendDm(userId: Snowflake, payload: DiscordPayload): Promise<boolean>;
  sendToChannel(channelId: Snowflake, payload: DiscordPayload): Promise<void>;
  listForumChannels(guildId: Snowflake): Promise<ForumChannelInfo[]>;
  /** 活跃帖子（全服） */
  listActiveThreads(guildId: Snowflake): Promise<ForumThreadInfo[]>;
  /** 已归档帖子，按归档时间倒序分页；before 为上一页最后一个帖子的归档时间 */
  listArchivedThreads(forumId: Snowflake, before?: Date): Promise<{ threads: ForumThreadInfo[]; hasMore: boolean; nextBefore?: Date }>;
  /** 首楼原文；已删返回 undefined */
  fetchStarterContent(threadId: Snowflake): Promise<string | undefined>;
  /** 单个帖子元信息；已删或非论坛帖子返回 undefined */
  fetchThread(threadId: Snowflake): Promise<ForumThreadInfo | undefined>;
}

// ---------- 节日（packages/festival 实现，agent 读取） ----------

/** 当前生效的节日在一次回复里需要的全部信息。 */
export interface FestivalContext {
  festivalId: string;
  name: string;
  /** 追加在人设之后的节日段落（装扮、氛围、额外规则），已渲染好 */
  promptBlock: string;
  /** 占位符名（不含尖括号）→ Discord 表情代码；覆盖默认表情包里的同名占位符 */
  emoji: Record<string, string[]>;
}

export interface FestivalProvider {
  current(now: Date): Promise<FestivalContext | undefined>;
}

// ---------- 一次性生成（暖贴等非对话场景） ----------

export interface TextGenerator {
  /** 单轮生成，不带工具；system 原样作为系统提示词 */
  generate(request: {
    system: string;
    /** images 只对 user 消息生效（投喂等看图场景） */
    messages: { role: "user" | "assistant"; text: string; images?: ImageInput[] }[];
    signal?: AbortSignal;
    temperature?: number;
  }): Promise<string>;
}
