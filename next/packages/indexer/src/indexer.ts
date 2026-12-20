import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, inArray } from "drizzle-orm";
import {
  backfillStatus,
  chunks,
  documents,
  processedThreads,
  type Db,
} from "@bg/db";
import {
  logger,
  toVectorLiteral,
  type DiscordPort,
  type DiscordSearchHit,
  type DiscordSearchQuery,
  type Embedder,
  type ForumChannelInfo,
  type ForumThreadInfo,
  type ThreadMessageHit,
  type Snowflake,
} from "@bg/core";
import {
  buildPostDocument,
  buildThreadDocument,
  chunkDocument,
  type DocumentDraft,
  type ForumPostReason,
} from "./documents.ts";

/** Discord guild 搜索单次最多 25 条。 */
const SEARCH_PAGE_SIZE = 25;
const SEARCH_MAX_OFFSET = 9_975;
/**
 * 单个帖子最多取这么多条命中（按时间倒序，即最新的）。大赌场这类几十万楼的帖子，
 * 带链接/附件的消息上万条，翻满 9975 要 400 次请求，收益很低。
 */
const SINGLE_THREAD_HIT_CAP = 1_000;
/**
 * Discord 网关限制 HTTP 请求行 <= 4094 字节（单条 snowflake 参数约 31 字节），
 * 远低于文档宣称的 500 channel_id / 100 author_id；把组合总数控在 80 内（约 2600 字节）。
 */
const CHANNEL_QUERY_MAX = 50;
const AUTHOR_QUERY_MAX = 40;
const COMBINED_QUERY_ID_MAX = 80;
const THREAD_BATCH_MAX = 50;
/** 回填补录时每个帖子最多收集这么多条高价值消息，避免超大帖子吃满额度。 */
const POSTS_PER_THREAD_CAP = 1_000;
/** GET /channels/{id}/messages 单页上限。 */
const MESSAGE_PAGE_SIZE = 100;
/**
 * 消息列表接口的页间隔。搜索接口是 2s 一页，这里 100 条一页且由 discord.js 自动处理 429，
 * 250ms 足够稳，速度比回填用的搜索间隔快一个数量级。
 */
const MESSAGE_PAGE_PACE_MS = 250;
const EMBED_BATCH_SIZE = 32;
const BACKFILL_CONCURRENCY = 1;
const DEFAULT_DEBOUNCE_MS = 30_000;
const DEFAULT_BACKFILL_DELAY_MS = 0;

type ChannelSearchFilter = Omit<
  DiscordSearchQuery,
  "content" | "channelIds" | "limit" | "offset"
>;

export interface IndexerDeps {
  db: Db;
  discord: DiscordPort;
  embedder: Embedder;
  guildIds: Snowflake[];
  excludedForumIds?: Snowflake[];
}

export interface ForumMessageEvent {
  messageId: Snowflake;
  guildId: Snowflake;
  threadId: Snowflake;
  forumId: Snowflake;
  threadTitle: string;
  threadOwnerId: Snowflake;
  authorId: Snowflake;
  authorName: string;
  content: string;
  createdAt: Date;
  isBot: boolean;
  pinned: boolean;
  hasLink: boolean;
  hasAttachment: boolean;
}

export interface ForumMessageDeleteEvent {
  threadId: Snowflake;
  messageId: Snowflake;
}

export interface ForumIndexer {
  indexThread(threadId: Snowflake): Promise<void>;
  onThreadCreate(thread: { id: Snowflake }): Promise<void>;
  onMessage(facts: ForumMessageEvent): Promise<void>;
  onMessageUpdate(facts: ForumMessageEvent): Promise<void>;
  onMessageDelete(facts: ForumMessageDeleteEvent): Promise<void>;
  onThreadDelete(threadId: Snowflake): Promise<void>;
  runBackfill(opts?: { signal?: AbortSignal }): Promise<void>;
}

/** 帖内高价值消息判定：置顶 > 帖主长文 > 带链接 > 带附件。 */
export function highValueReason(
  facts: Pick<
    ForumMessageEvent,
    | "messageId"
    | "threadId"
    | "authorId"
    | "threadOwnerId"
    | "content"
    | "isBot"
    | "pinned"
    | "hasLink"
    | "hasAttachment"
  >,
): ForumPostReason | undefined {
  if (facts.isBot || facts.messageId === facts.threadId) return undefined;
  const length = facts.content.trim().length;
  if (length === 0) return undefined;
  if (facts.pinned) return "pinned";
  if (facts.authorId === facts.threadOwnerId && length > 50) return "owner";
  if (facts.hasLink && length > 20) return "link";
  if (facts.hasAttachment && length > 20) return "file";
  return undefined;
}

function messageUrl(guildId: Snowflake, threadId: Snowflake, messageId: Snowflake): string {
  return `https://discord.com/channels/${guildId}/${threadId}/${messageId}`;
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

function dedupeHits(hits: readonly DiscordSearchHit[]): DiscordSearchHit[] {
  const seen = new Set<Snowflake>();
  const unique: DiscordSearchHit[] = [];
  for (const hit of hits) {
    if (seen.has(hit.messageId)) continue;
    seen.add(hit.messageId);
    unique.push(hit);
  }
  return unique;
}

type ExistingDocument = { id: number; metadata: Record<string, unknown> };

interface PreparedDocument {
  draft: DocumentDraft;
  changed: boolean;
  id?: number;
  chunkTexts: string[];
  embeddings: string[];
}

export function createForumIndexer(
  deps: IndexerDeps,
  options: { debounceMs?: number; backfillDelayMs?: number } = {},
): ForumIndexer {
  const { db, discord, embedder } = deps;
  const excluded = new Set(deps.excludedForumIds ?? []);
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const backfillDelayMs = options.backfillDelayMs ?? DEFAULT_BACKFILL_DELAY_MS;

  const forumsByGuild = new Map<Snowflake, Promise<Map<Snowflake, ForumChannelInfo>>>();
  const running = new Map<Snowflake, Promise<void>>();
  const scheduled = new Map<Snowflake, Promise<void>>();
  const memberNames = new Map<string, string>();

  async function pace(signal?: AbortSignal): Promise<void> {
    if (backfillDelayMs <= 0 || signal?.aborted) return;
    try {
      await sleep(backfillDelayMs, undefined, { signal });
    } catch {
      // signal aborted
    }
  }

  function forumsFor(guildId: Snowflake): Promise<Map<Snowflake, ForumChannelInfo>> {
    const cached = forumsByGuild.get(guildId);
    if (cached) return cached;
    const loading = discord.listForumChannels(guildId).then(
      (forums) => new Map(forums.map((forum) => [forum.id, forum])),
    );
    forumsByGuild.set(guildId, loading);
    loading.catch(() => forumsByGuild.delete(guildId));
    return loading;
  }

  async function lookupForum(
    guildId: Snowflake,
    forumId: Snowflake,
  ): Promise<ForumChannelInfo | undefined> {
    const cached = (await forumsFor(guildId)).get(forumId);
    if (cached) return cached;
    // 缓存可能早于新论坛频道创建；未命中时刷新一次再判断。
    forumsByGuild.delete(guildId);
    return (await forumsFor(guildId)).get(forumId);
  }

  /**
   * 频道批次搜索：offset 到底后用 channel_id 对半拆，避免单个查询超过 9975 上限；
   * 同时控制 channel_id + author_id 总数不超过 COMBINED_QUERY_ID_MAX，防止 400 Request Line is too large。
   */
  async function searchInChannels(
    guildId: Snowflake,
    channelIds: Snowflake[],
    filter: ChannelSearchFilter,
    paceOpts?: { paced?: boolean; signal?: AbortSignal },
  ): Promise<DiscordSearchHit[]> {
    if (channelIds.length === 0 || paceOpts?.signal?.aborted) return [];
    const authorCount = filter.authorIds?.length ?? 0;
    const maxChannels = Math.min(
      CHANNEL_QUERY_MAX,
      Math.max(1, COMBINED_QUERY_ID_MAX - authorCount),
    );
    if (channelIds.length > maxChannels) {
      const parts: DiscordSearchHit[] = [];
      for (const ids of chunkArray(channelIds, maxChannels)) {
        if (paceOpts?.signal?.aborted) break;
        parts.push(...(await searchInChannels(guildId, ids, filter, paceOpts)));
      }
      return dedupeHits(parts);
    }

    const hits: DiscordSearchHit[] = [];
    const seen = new Set<Snowflake>();
    let offset = 0;

    const splitSearch = async (): Promise<DiscordSearchHit[]> => {
      const middle = Math.ceil(channelIds.length / 2);
      const left = await searchInChannels(
        guildId,
        channelIds.slice(0, middle),
        filter,
        paceOpts,
      );
      const right = await searchInChannels(
        guildId,
        channelIds.slice(middle),
        filter,
        paceOpts,
      );
      return dedupeHits([...hits, ...left, ...right]);
    };

    for (;;) {
      if (paceOpts?.signal?.aborted) return hits;
      if (paceOpts?.paced) await pace(paceOpts.signal);
      if (paceOpts?.signal?.aborted) return hits;
      const page = await discord.searchMessages(guildId, {
        ...filter,
        content: "",
        channelIds,
        limit: SEARCH_PAGE_SIZE,
        offset,
      });
      for (const hit of page) {
        if (seen.has(hit.messageId)) continue;
        seen.add(hit.messageId);
        hits.push(hit);
      }
      // 文档说明不能靠返回条数判断是否还有下一页，用 total_results 或空页收尾。
      const total = page[0]?.totalResults;
      if (total !== undefined && total > SEARCH_MAX_OFFSET && channelIds.length > 1) {
        return splitSearch();
      }
      if (page.length === 0) return hits;
      offset += page.length;
      if (total !== undefined && offset >= total) return hits;
      if (channelIds.length === 1 && offset >= SINGLE_THREAD_HIT_CAP) return hits;
      if (offset >= SEARCH_MAX_OFFSET) {
        return channelIds.length > 1 ? splitSearch() : hits;
      }
    }
  }

  interface OwnerQuery {
    ownerIds: Snowflake[];
    channelIds: Snowflake[];
  }

  /** 帖主长文查询：author_id <= 40、channel_id <= 50，且两者合计 <= 80，保证 GET 请求行 < 4094B。 */
  function buildOwnerQueries(threads: readonly ForumThreadInfo[]): OwnerQuery[] {
    const idsByOwner = new Map<Snowflake, Snowflake[]>();
    for (const thread of threads) {
      const ids = idsByOwner.get(thread.ownerId);
      if (ids) ids.push(thread.id);
      else idsByOwner.set(thread.ownerId, [thread.id]);
    }

    const queries: OwnerQuery[] = [];
    let ownerIds: Snowflake[] = [];
    let channelIds: Snowflake[] = [];
    const flush = (): void => {
      if (ownerIds.length === 0) return;
      queries.push({ ownerIds, channelIds });
      ownerIds = [];
      channelIds = [];
    };

    for (const [ownerId, ids] of idsByOwner) {
      for (const chunk of chunkArray(ids, CHANNEL_QUERY_MAX)) {
        const addingOwner = ownerIds.includes(ownerId) ? 0 : 1;
        if (
          ownerIds.length + addingOwner > AUTHOR_QUERY_MAX ||
          channelIds.length + chunk.length > CHANNEL_QUERY_MAX ||
          ownerIds.length + addingOwner + channelIds.length + chunk.length > COMBINED_QUERY_ID_MAX
        ) {
          flush();
        }
        if (!ownerIds.includes(ownerId)) ownerIds.push(ownerId);
        channelIds.push(...chunk);
      }
    }
    flush();
    return queries;
  }

  async function collectOwnerHits(
    guildId: Snowflake,
    threads: readonly ForumThreadInfo[],
    paceOpts?: { paced?: boolean; signal?: AbortSignal },
  ): Promise<DiscordSearchHit[]> {
    const hits: DiscordSearchHit[] = [];
    for (const query of buildOwnerQueries(threads)) {
      if (paceOpts?.signal?.aborted) break;
      hits.push(
        ...(await searchInChannels(
          guildId,
          query.channelIds,
          { authorIds: query.ownerIds },
          paceOpts,
        )),
      );
    }
    return hits;
  }

  /**
   * 一次取一批帖子的高价值消息。搜索按频道批量做，结果再按 channelId 分回帖子。
   * 优先级：pinned > owner > link > file。
   */
  async function collectPostDraftsBatch(
    threads: readonly ForumThreadInfo[],
    forum: ForumChannelInfo,
    paceOpts?: { paced?: boolean; signal?: AbortSignal },
  ): Promise<Map<Snowflake, DocumentDraft[]>> {
    const draftsByThread = new Map<Snowflake, DocumentDraft[]>();
    if (threads.length === 0) return draftsByThread;

    const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
    const guildId = threads[0]!.guildId;
    const channelIds = threads.map((thread) => thread.id);
    let pinnedHits: DiscordSearchHit[];
    let ownerHits: DiscordSearchHit[];
    let linkHits: DiscordSearchHit[];
    let fileHits: DiscordSearchHit[];
    if (paceOpts?.paced) {
      pinnedHits = await searchInChannels(guildId, channelIds, { pinned: true }, paceOpts);
      ownerHits = await collectOwnerHits(guildId, threads, paceOpts);
      linkHits = await searchInChannels(guildId, channelIds, { has: ["link"] }, paceOpts);
      fileHits = await searchInChannels(guildId, channelIds, { has: ["file"] }, paceOpts);
    } else {
      [pinnedHits, ownerHits, linkHits, fileHits] = await Promise.all([
        searchInChannels(guildId, channelIds, { pinned: true }),
        collectOwnerHits(guildId, threads),
        searchInChannels(guildId, channelIds, { has: ["link"] }),
        searchInChannels(guildId, channelIds, { has: ["file"] }),
      ]);
    }

    const picked = new Map<
      Snowflake,
      Map<Snowflake, { hit: DiscordSearchHit; reason: ForumPostReason }>
    >();
    const consider = (
      hits: readonly DiscordSearchHit[],
      reason: ForumPostReason,
      minLength: number,
      ownerOnly = false,
    ): void => {
      for (const hit of hits) {
        const thread = threadsById.get(hit.channelId);
        if (!thread) continue;
        if (hit.isBot || hit.messageId === thread.id) continue;
        if (hit.content.trim().length <= minLength) continue;
        if (ownerOnly && hit.authorId !== thread.ownerId) continue;
        let forThread = picked.get(thread.id);
        if (!forThread) {
          forThread = new Map();
          picked.set(thread.id, forThread);
        }
        if (forThread.has(hit.messageId)) continue;
        forThread.set(hit.messageId, { hit, reason });
      }
    };

    consider(pinnedHits, "pinned", 0);
    consider(ownerHits, "owner", 50, true);
    consider(linkHits, "link", 20);
    consider(fileHits, "file", 20);

    for (const thread of threads) {
      const forThread = picked.get(thread.id);
      if (!forThread) {
        draftsByThread.set(thread.id, []);
        continue;
      }
      draftsByThread.set(
        thread.id,
        [...forThread.values()]
          .sort(
            (left, right) =>
              left.hit.createdAt.getTime() - right.hit.createdAt.getTime() ||
              left.hit.messageId.localeCompare(right.hit.messageId),
          )
          .map(({ hit, reason }) =>
            buildPostDocument(
              {
                messageId: hit.messageId,
                guildId: thread.guildId,
                forumId: forum.id,
                threadId: thread.id,
                threadTitle: thread.title,
                authorId: hit.authorId,
                authorName: hit.authorName,
                content: hit.content,
                createdAt: hit.createdAt,
                url: hit.url,
              },
              reason,
            ),
          ),
      );
    }

    return draftsByThread;
  }

  /**
   * 回填补录用：直接按消息列表读帖子，本地筛高价值消息（置顶 > 帖主 > 链接 > 附件）。
   * 搜索接口一页只有 25 条且要串行、受 9975 上限约束；消息列表一页 100 条，快 4 倍以上。
   */
  async function collectPostDraftsFromMessages(
    thread: ForumThreadInfo,
    forum: ForumChannelInfo,
    signal?: AbortSignal,
  ): Promise<DocumentDraft[]> {
    const picked = new Map<Snowflake, { hit: ThreadMessageHit; reason: ForumPostReason }>();
    let before: Snowflake | undefined;
    for (;;) {
      if (signal?.aborted) break;
      await sleep(MESSAGE_PAGE_PACE_MS, undefined, { signal }).catch(() => {});
      if (signal?.aborted) break;
      const page = await discord.fetchThreadMessages(thread.id, {
        before,
        limit: MESSAGE_PAGE_SIZE,
      });
      if (page.length === 0) break;

      for (const hit of page) {
        if (hit.messageId === thread.id || hit.isBot) continue;
        let reason: ForumPostReason | undefined;
        let minLength = 0;
        if (hit.pinned) {
          reason = "pinned";
        } else if (hit.authorId === thread.ownerId) {
          reason = "owner";
          minLength = 50;
        } else if (hit.hasLink) {
          reason = "link";
          minLength = 20;
        } else if (hit.hasAttachment) {
          reason = "file";
          minLength = 20;
        }
        if (!reason) continue;
        if (hit.content.trim().length <= minLength) continue;
        if (picked.has(hit.messageId)) continue;
        picked.set(hit.messageId, { hit, reason });
      }

      before = page[page.length - 1]!.messageId;
      if (page.length < MESSAGE_PAGE_SIZE) break;
      if (picked.size >= POSTS_PER_THREAD_CAP) break;
    }

    return [...picked.values()]
      .sort(
        (left, right) =>
          left.hit.createdAt.getTime() - right.hit.createdAt.getTime() ||
          left.hit.messageId.localeCompare(right.hit.messageId),
      )
      .map(({ hit, reason }) =>
        buildPostDocument(
          {
            messageId: hit.messageId,
            guildId: thread.guildId,
            forumId: forum.id,
            threadId: thread.id,
            threadTitle: thread.title,
            authorId: hit.authorId,
            authorName: hit.authorName,
            content: hit.content,
            createdAt: hit.createdAt,
            url: messageUrl(thread.guildId, thread.id, hit.messageId),
          },
          reason,
        ),
      );
  }

  async function embedInBatches(texts: string[]): Promise<string[]> {
    const vectors: string[] = [];
    for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
      const batch = texts.slice(start, start + EMBED_BATCH_SIZE);
      const result = await embedder.embed(batch);
      if (result.length !== batch.length) {
        throw new Error(`Embedder 返回 ${result.length} 条向量，期望 ${batch.length}`);
      }
      for (const vector of result) vectors.push(toVectorLiteral(vector));
    }
    return vectors;
  }

  async function loadExisting(threadId: Snowflake): Promise<Map<string, ExistingDocument>> {
    const rows = await db
      .select({
        id: documents.id,
        kind: documents.kind,
        externalId: documents.externalId,
        metadata: documents.metadata,
      })
      .from(documents)
      .where(
        and(
          eq(documents.threadId, threadId),
          inArray(documents.kind, ["forum_thread", "forum_post"]),
        ),
      );
    return new Map(
      rows.map((row) => [
        `${row.kind}:${row.externalId}`,
        { id: row.id, metadata: row.metadata },
      ]),
    );
  }

  async function saveDocuments(drafts: DocumentDraft[]): Promise<void> {
    const threadId = drafts[0]?.threadId;
    if (!threadId) return;
    const existing = await loadExisting(threadId);

    const prepared: PreparedDocument[] = drafts.map((draft) => {
      const previous = existing.get(`${draft.kind}:${draft.externalId}`);
      const hash = String(draft.metadata.contentHash);
      const previousHash =
        typeof previous?.metadata.contentHash === "string" ? previous.metadata.contentHash : undefined;
      const changed = !previous || previousHash !== hash;
      return {
        draft,
        changed,
        id: previous?.id,
        chunkTexts: changed ? chunkDocument(draft.title, draft.content) : [],
        embeddings: [],
      };
    });

    const texts = prepared.flatMap((item) => item.chunkTexts);
    const embeddings = await embedInBatches(texts);
    let cursor = 0;
    for (const item of prepared) {
      if (!item.changed) continue;
      item.embeddings = embeddings.slice(cursor, cursor + item.chunkTexts.length);
      cursor += item.chunkTexts.length;
    }

    for (const item of prepared) {
      if (!item.changed) {
        await db
          .update(documents)
          .set({ metadata: item.draft.metadata, updatedAt: new Date() })
          .where(eq(documents.id, item.id!));
        continue;
      }

      await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(documents)
          .values({
            kind: item.draft.kind,
            externalId: item.draft.externalId,
            guildId: item.draft.guildId,
            channelId: item.draft.channelId,
            threadId: item.draft.threadId,
            authorId: item.draft.authorId,
            title: item.draft.title,
            content: item.draft.content,
            metadata: item.draft.metadata,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [documents.kind, documents.externalId],
            set: {
              guildId: item.draft.guildId,
              channelId: item.draft.channelId,
              threadId: item.draft.threadId,
              authorId: item.draft.authorId,
              title: item.draft.title,
              content: item.draft.content,
              metadata: item.draft.metadata,
              updatedAt: new Date(),
            },
          })
          .returning({ id: documents.id });
        if (!row) throw new Error(`写入文档 ${item.draft.kind}:${item.draft.externalId} 失败`);

        await tx.delete(chunks).where(eq(chunks.documentId, row.id));
        if (item.chunkTexts.length > 0) {
          await tx.insert(chunks).values(
            item.chunkTexts.map((text, index) => ({
              documentId: row.id,
              chunkIndex: index,
              text,
              embedding: item.embeddings[index]!,
            })),
          );
        }
      });
    }
  }

  async function markProcessed(threadId: Snowflake): Promise<void> {
    await db
      .insert(processedThreads)
      .values({ threadId })
      .onConflictDoUpdate({ target: processedThreads.threadId, set: { processedAt: new Date() } });
  }

  async function deleteThreadDocuments(threadId: Snowflake): Promise<void> {
    await db
      .delete(documents)
      .where(
        and(
          inArray(documents.kind, ["forum_thread", "forum_post"]),
          eq(documents.threadId, threadId),
        ),
      );
    await db.delete(processedThreads).where(eq(processedThreads.threadId, threadId));
  }

  async function saveIndexedThread(
    thread: ForumThreadInfo,
    forum: ForumChannelInfo,
    starter: string,
    postDrafts: DocumentDraft[],
  ): Promise<void> {
    const key = `${thread.guildId}:${thread.ownerId}`;
    let authorName = memberNames.get(key);
    if (authorName === undefined) {
      const member = await discord.fetchMember(thread.guildId, thread.ownerId);
      authorName = member?.displayName ?? "未知作者";
      memberNames.set(key, authorName);
    }
    await saveDocuments([
      buildThreadDocument(thread, forum, authorName, starter),
      ...postDrafts,
    ]);
    await markProcessed(thread.id);
  }

  async function indexThreadFromInfo(
    thread: ForumThreadInfo,
    forum: ForumChannelInfo,
    postDrafts: DocumentDraft[],
  ): Promise<void> {
    if (excluded.has(thread.parentId)) return;
    const starter = await discord.fetchStarterContent(thread.id);
    if (starter === undefined) {
      await deleteThreadDocuments(thread.id);
      return;
    }
    await saveIndexedThread(thread, forum, starter, postDrafts);
  }

  async function indexThreadCore(threadId: Snowflake): Promise<void> {
    const thread = await discord.fetchThread(threadId);
    if (!thread) {
      await deleteThreadDocuments(threadId);
      return;
    }
    if (excluded.has(thread.parentId)) return;

    const forum = await lookupForum(thread.guildId, thread.parentId);
    if (!forum) return;

    const starter = await discord.fetchStarterContent(threadId);
    if (starter === undefined) {
      await deleteThreadDocuments(threadId);
      return;
    }

    const postDrafts = await collectPostDraftsBatch([thread], forum);
    await saveIndexedThread(thread, forum, starter, postDrafts.get(threadId) ?? []);
  }

  function indexThread(threadId: Snowflake): Promise<void> {
    const active = running.get(threadId);
    if (active) return active;
    const task = indexThreadCore(threadId).finally(() => running.delete(threadId));
    running.set(threadId, task);
    return task;
  }

  function scheduleIndex(threadId: Snowflake): Promise<void> {
    const pending = scheduled.get(threadId);
    if (pending) return pending;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    scheduled.set(threadId, promise);
    setTimeout(() => {
      scheduled.delete(threadId);
      indexThread(threadId).then(resolve, reject);
    }, debounceMs);
    // 事件回调通常不 await；失败要留日志而不是变成未处理的 rejection。
    promise.catch((error) => logger.error({ err: error, threadId }, "论坛帖子重索引失败"));
    return promise;
  }

  async function upsertPost(facts: ForumMessageEvent, reason: ForumPostReason): Promise<void> {
    const forum = await lookupForum(facts.guildId, facts.forumId);
    if (!forum) return;
    const draft = buildPostDocument(
      {
        messageId: facts.messageId,
        guildId: facts.guildId,
        forumId: facts.forumId,
        threadId: facts.threadId,
        threadTitle: facts.threadTitle,
        authorId: facts.authorId,
        authorName: facts.authorName,
        content: facts.content,
        createdAt: facts.createdAt,
        url: messageUrl(facts.guildId, facts.threadId, facts.messageId),
      },
      reason,
    );
    await saveDocuments([draft]);
  }

  async function onMessage(facts: ForumMessageEvent): Promise<void> {
    if (excluded.has(facts.forumId)) return;
    if (facts.messageId === facts.threadId) {
      await scheduleIndex(facts.threadId);
      return;
    }
    const reason = highValueReason(facts);
    if (!reason) return;
    await upsertPost(facts, reason);
  }

  async function onMessageUpdate(facts: ForumMessageEvent): Promise<void> {
    if (excluded.has(facts.forumId)) return;
    if (facts.messageId === facts.threadId) {
      await scheduleIndex(facts.threadId);
      return;
    }
    const reason = highValueReason(facts);
    if (!reason) {
      await db
        .delete(documents)
        .where(and(eq(documents.kind, "forum_post"), eq(documents.externalId, facts.messageId)));
      return;
    }
    await upsertPost(facts, reason);
  }

  async function indexThreadBatch(
    threads: readonly ForumThreadInfo[],
    signal: AbortSignal | undefined,
    mode: "search" | "messages",
  ): Promise<void> {
    const groups = new Map<
      string,
      { guildId: Snowflake; forumId: Snowflake; threads: ForumThreadInfo[] }
    >();
    for (const thread of threads) {
      const key = `${thread.guildId}:${thread.parentId}`;
      const group = groups.get(key);
      if (group) group.threads.push(thread);
      else {
        groups.set(key, {
          guildId: thread.guildId,
          forumId: thread.parentId,
          threads: [thread],
        });
      }
    }

    for (const group of groups.values()) {
      if (signal?.aborted) return;
      const forum = await lookupForum(group.guildId, group.forumId);
      if (!forum) continue;
      if (mode === "messages") {
        // 归档帖子：逐帖读消息列表，本地筛高价值消息。
        for (const thread of group.threads) {
          if (signal?.aborted) return;
          const drafts = await collectPostDraftsFromMessages(thread, forum, signal);
          if (signal?.aborted) return;
          await indexThreadFromInfo(thread, forum, drafts);
        }
        continue;
      }
      const draftsByThread = await collectPostDraftsBatch(group.threads, forum, {
        paced: true,
        signal,
      });
      await mapLimit(group.threads, BACKFILL_CONCURRENCY, async (thread) => {
        if (signal?.aborted) return;
        await pace(signal);
        if (signal?.aborted) return;
        await indexThreadFromInfo(thread, forum, draftsByThread.get(thread.id) ?? []);
      });
    }
  }

  async function maybeIndexThreads(
    threads: readonly ForumThreadInfo[],
    signal: AbortSignal | undefined,
    mode: "search" | "messages",
  ): Promise<void> {
    if (signal?.aborted || threads.length === 0) return;
    const unique = [
      ...new Map(
        threads
          .filter((thread) => !excluded.has(thread.parentId))
          .map((thread) => [thread.id, thread]),
      ).values(),
    ];
    if (unique.length === 0) return;

    const ids = unique.map((thread) => thread.id);
    // 已处理且首楼文档还在：首楼编辑由实时 onMessageUpdate 负责，回填直接跳过。
    const [processedRows, documentRows] = await Promise.all([
      db
        .select({ threadId: processedThreads.threadId })
        .from(processedThreads)
        .where(inArray(processedThreads.threadId, ids)),
      db
        .select({ externalId: documents.externalId })
        .from(documents)
        .where(
          and(
            eq(documents.kind, "forum_thread"),
            inArray(documents.externalId, ids),
          ),
        ),
    ]);
    const processed = new Set(processedRows.map((row) => row.threadId));
    const documented = new Set(documentRows.map((row) => row.externalId));
    const pending = unique.filter(
      (thread) => !(processed.has(thread.id) && documented.has(thread.id)),
    );

    for (const batch of chunkArray(pending, THREAD_BATCH_MAX)) {
      if (signal?.aborted) return;
      await indexThreadBatch(batch, signal, mode);
    }
  }

  async function mapLimit<T>(
    items: readonly T[],
    limit: number,
    fn: (item: T) => Promise<void>,
  ): Promise<void> {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) return;
        await fn(items[index]!);
      }
    });
    await Promise.all(workers);
  }

  async function saveBackfillStatus(
    channelId: Snowflake,
    oldestKnownTimestamp: Date | undefined,
    isComplete: boolean,
  ): Promise<void> {
    await db
      .insert(backfillStatus)
      .values({
        channelId,
        oldestKnownTimestamp: oldestKnownTimestamp ?? null,
        isComplete,
      })
      .onConflictDoUpdate({
        target: backfillStatus.channelId,
        set: { oldestKnownTimestamp: oldestKnownTimestamp ?? null, isComplete },
      });
  }

  async function runBackfill(opts: { signal?: AbortSignal } = {}): Promise<void> {
    const { signal } = opts;
    for (const guildId of deps.guildIds) {
      if (signal?.aborted) return;
      // 每轮回填重新发现论坛频道，避免长期运行后看不到新建频道。
      forumsByGuild.delete(guildId);
      const forums = [...(await forumsFor(guildId)).values()].filter(
        (forum) => !excluded.has(forum.id),
      );
      const activeThreads = await discord.listActiveThreads(guildId);

      for (const forum of forums) {
        if (signal?.aborted) return;
        await maybeIndexThreads(
          activeThreads.filter((thread) => thread.parentId === forum.id),
          signal,
          "search",
        );

        const [status] = await db
          .select({
            oldestKnownTimestamp: backfillStatus.oldestKnownTimestamp,
            isComplete: backfillStatus.isComplete,
          })
          .from(backfillStatus)
          .where(eq(backfillStatus.channelId, forum.id))
          .limit(1);
        if (status?.isComplete) continue;

        let before = status?.oldestKnownTimestamp ?? undefined;
        while (!signal?.aborted) {
          await pace(signal);
          if (signal?.aborted) break;
          const page = await discord.listArchivedThreads(forum.id, before);
          await maybeIndexThreads(page.threads, signal, "messages");
          if (!page.hasMore || !page.nextBefore) {
            await saveBackfillStatus(forum.id, before, true);
            break;
          }
          before = page.nextBefore;
          await saveBackfillStatus(forum.id, before, false);
        }
      }
    }
  }

  return {
    indexThread,
    onThreadCreate: (thread) => scheduleIndex(thread.id),
    onMessage,
    onMessageUpdate,
    async onMessageDelete(facts) {
      if (facts.messageId === facts.threadId) {
        await deleteThreadDocuments(facts.threadId);
        return;
      }
      await db
        .delete(documents)
        .where(and(eq(documents.kind, "forum_post"), eq(documents.externalId, facts.messageId)));
    },
    onThreadDelete: deleteThreadDocuments,
    runBackfill,
  };
}
