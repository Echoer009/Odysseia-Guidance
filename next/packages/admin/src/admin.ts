import {
  and,
  asc,
  eq,
  gt,
  ilike,
  isNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { Embedder } from "@bg/core";
import { UserError } from "@bg/core";
import {
  auditLog,
  blacklists,
  channelSettings,
  documents,
  createSettingsRepo,
  guildSettings,
  warmupChannels,
  workEvents,
  type Db,
} from "@bg/db";
import {
  formatGeneralContent,
  formatMemberContent,
  generalChunkSource,
  insertDocumentWithChunks,
  memberChunkSource,
  parseGeneralContent,
  updateDocumentWithChunks,
  type DocumentDraft,
  type MemberProfile,
} from "./knowledge.ts";

export const ADMIN_PAGE_SIZE = 10;
export const DEFAULT_PROTECTED_TOOLS = ["issue_user_warning"];

export interface Page<T> {
  total: number;
  page: number;
  pageSize: number;
  items: T[];
}

export interface MemberRecord {
  id: number;
  name: string;
  discordId: string | null;
  personality: string;
  background: string;
  preferences: string;
  summary: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemberProfileInput {
  name: string;
  discordId: string;
  personality: string;
  background?: string;
  preferences?: string;
}

export interface KnowledgeRecord {
  id: number;
  title: string;
  category: string;
  content: string;
  externalId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface KnowledgeInput {
  title: string;
  category: string;
  content: string;
  contributorId?: string;
}

export interface WorkEventRecord {
  id: number;
  eventType: string;
  name: string;
  description: string;
  rewardRangeMin: number;
  rewardRangeMax: number;
  goodEventDescription: string | null;
  goodEventModifier: number | null;
  badEventDescription: string | null;
  badEventModifier: number | null;
  enabled: boolean;
  createdBy: string | null;
  createdAt: Date;
}

export interface WorkEventUpdate {
  name?: string;
  description?: string;
  rewardRangeMin?: number;
  rewardRangeMax?: number;
  goodEventDescription?: string | null;
  goodEventModifier?: number | null;
  badEventDescription?: string | null;
  badEventModifier?: number | null;
  enabled?: boolean;
}

export interface BlacklistBanInput {
  userId: string;
  guildId: string | null;
  minutes: number;
  reason: string;
  now: Date;
}

export interface CooldownSettingValue {
  chatEnabled?: boolean | null;
  cooldownSeconds?: number | null;
  cooldownDuration?: number | null;
  cooldownLimit?: number | null;
}

export interface CooldownSettingRow {
  guildId: string;
  entityId: string;
  entityType: "channel" | "category";
  chatEnabled: boolean | null;
  cooldownSeconds: number | null;
  cooldownDuration: number | null;
  cooldownLimit: number | null;
}

export interface SwitchState {
  chat: boolean;
  feeding: boolean;
  replyDelay: number;
}

export type SwitchKey = "chat" | "feeding" | "replyDelay";

export interface AdminService {
  members: {
    search(q: string, page: number): Promise<Page<MemberRecord>>;
    get(id: number): Promise<MemberRecord | undefined>;
    update(id: number, fields: Partial<MemberProfileInput>, now: Date): Promise<void>;
    create(fields: MemberProfileInput, now: Date): Promise<number>;
  };
  knowledge: {
    search(q: string, page: number): Promise<Page<KnowledgeRecord>>;
    get(id: number): Promise<KnowledgeRecord | undefined>;
    create(input: KnowledgeInput, now: Date): Promise<number>;
    update(id: number, fields: Partial<KnowledgeInput>, now: Date): Promise<void>;
    remove(id: number): Promise<void>;
  };
  workEvents: {
    list(page: number): Promise<Page<WorkEventRecord>>;
    get(id: number): Promise<WorkEventRecord | undefined>;
    update(id: number, fields: WorkEventUpdate): Promise<void>;
  };
  blacklist: {
    ban(input: BlacklistBanInput): Promise<void>;
    unban(userId: string, guildId: string | null): Promise<boolean>;
  };
  cooldown: {
    get(
      guildId: string,
      entityId: string,
    ): Promise<CooldownSettingRow | undefined>;
    set(
      guildId: string,
      entityId: string,
      entityType: "channel" | "category",
      value: CooldownSettingValue,
      now: Date,
    ): Promise<void>;
  };
  warmup: {
    channels(guildId: string): Promise<string[]>;
    setChannels(guildId: string, ids: string[]): Promise<void>;
    enabled(guildId: string): Promise<boolean>;
    setEnabled(guildId: string, value: boolean): Promise<void>;
  };
  switches: {
    get(): Promise<SwitchState>;
    set(key: SwitchKey, value: boolean | number): Promise<void>;
  };
  tools: {
    disabled(): Promise<string[]>;
    protected(): Promise<string[]>;
    setDisabled(names: string[]): Promise<void>;
    setProtected(names: string[]): Promise<void>;
  };
  memory: {
    summary(userId: string): Promise<string | undefined>;
    setSummary(userId: string, text: string): Promise<void>;
  };
}

function normalizePage(page: number): number {
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function paged<T>(items: T[], total: number, page: number): Page<T> {
  return { total, page, pageSize: ADMIN_PAGE_SIZE, items };
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function readString(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function memberProfile(metadata: Record<string, unknown>): Record<string, unknown> {
  return readRecord(metadata["profile"]);
}

function personalSummary(metadata: Record<string, unknown>): string | null {
  const value = metadata["personalSummary"];
  return typeof value === "string" ? value : null;
}

function profileOf(
  row: typeof documents.$inferSelect,
): MemberProfile {
  const metadata = readRecord(row.metadata);
  const profile = memberProfile(metadata);
  return {
    name: readString(profile, "name") ?? row.title ?? "",
    discordId:
      row.authorId ?? readString(profile, "discord_id") ?? "",
    personality: readString(profile, "personality") ?? "",
    background: readString(profile, "background") ?? "",
    preferences: readString(profile, "preferences") ?? "",
  };
}

function toMemberRecord(row: typeof documents.$inferSelect): MemberRecord {
  const profile = profileOf(row);
  const metadata = readRecord(row.metadata);
  return {
    id: row.id,
    name: profile.name,
    discordId: profile.discordId || null,
    personality: profile.personality,
    background: profile.background ?? "",
    preferences: profile.preferences ?? "",
    summary: personalSummary(metadata),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toKnowledgeRecord(
  row: typeof documents.$inferSelect,
): KnowledgeRecord {
  const metadata = readRecord(row.metadata);
  const parsed = parseGeneralContent(row.content);
  return {
    id: row.id,
    title: row.title ?? parsed.title ?? "",
    category: readString(metadata, "category") ?? parsed.category ?? "",
    content: parsed.content,
    externalId: row.externalId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toWorkEventRecord(
  row: typeof workEvents.$inferSelect,
): WorkEventRecord {
  return {
    id: row.id,
    eventType: row.eventType,
    name: row.name,
    description: row.description,
    rewardRangeMin: row.rewardRangeMin,
    rewardRangeMax: row.rewardRangeMax,
    goodEventDescription: row.goodEventDescription,
    goodEventModifier: row.goodEventModifier,
    badEventDescription: row.badEventDescription,
    badEventModifier: row.badEventModifier,
    enabled: row.enabled,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

function memberDraft(
  externalId: string,
  profile: MemberProfile,
  metadata: Record<string, unknown>,
  createdAt: Date,
  updatedAt: Date,
): DocumentDraft {
  return {
    kind: "member",
    externalId,
    title: profile.name,
    content: formatMemberContent(profile),
    chunkSource: memberChunkSource(profile),
    authorId: profile.discordId,
    metadata,
    createdAt,
    updatedAt,
  };
}

function buildMemberMetadata(
  old: Record<string, unknown>,
  profile: MemberProfile,
  source: string,
): Record<string, unknown> {
  return {
    ...old,
    profile: {
      name: profile.name,
      discord_id: profile.discordId,
      personality: profile.personality,
      background: profile.background ?? "",
      preferences: profile.preferences ?? "",
    },
    sourceMetadata: {
      name: profile.name,
      discord_id: profile.discordId,
      personality: profile.personality,
      background: profile.background ?? "",
      preferences: profile.preferences ?? "",
      source,
    },
    personalSummary: personalSummary(old),
    status: "approved",
  };
}

function slugExternalId(title: string, now: Date): string {
  const clean = title.replace(/[^\w\u4e00-\u9fff]/g, "_").slice(0, 50);
  return `${clean || "knowledge"}_${now.getTime()}`;
}

function splitSettings(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.toLowerCase() === "true" || value === "1";
}

export function createAdmin(deps: { db: Db; embedder: Embedder }): AdminService {
  const { db, embedder } = deps;
  const settings = createSettingsRepo(db);

  const memberWhere = (q: string): SQL | undefined => {
    const term = q.trim();
    if (!term) return undefined;
    if (/^\d+$/.test(term)) {
      return eq(documents.authorId, term);
    }
    return or(
      ilike(documents.title, `%${term}%`),
      ilike(documents.content, `%${term}%`),
    );
  };

  const loadMember = async (id: number) => {
    const rows = await db
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.kind, "member")))
      .limit(1);
    return rows[0];
  };

  const saveMember = async (
    row: typeof documents.$inferSelect,
    fields: Partial<MemberProfileInput>,
    now: Date,
  ): Promise<void> => {
    const current = profileOf(row);
    const profile: MemberProfile = {
      name: (fields.name ?? current.name).trim(),
      discordId: (fields.discordId ?? current.discordId).trim(),
      personality: (fields.personality ?? current.personality).trim(),
      background:
        fields.background !== undefined
          ? fields.background.trim()
          : current.background,
      preferences:
        fields.preferences !== undefined
          ? fields.preferences.trim()
          : current.preferences,
    };
    if (!profile.name || !profile.discordId || !profile.personality) {
      throw new UserError("名称、Discord ID 和性格特点都不能为空。");
    }
    const metadata = buildMemberMetadata(
      readRecord(row.metadata),
      profile,
      "admin_update",
    );
    await updateDocumentWithChunks(
      db,
      embedder,
      row.id,
      memberDraft(row.externalId, profile, metadata, row.createdAt, now),
    );
  };

  return {
    members: {
      async search(q, page) {
        const current = normalizePage(page);
        const where = and(eq(documents.kind, "member"), memberWhere(q));
        const [countRow] = await db
          .select({ total: sql<number>`count(*)::int` })
          .from(documents)
          .where(where);
        const rows = await db
          .select()
          .from(documents)
          .where(where)
          .orderBy(asc(documents.id))
          .limit(ADMIN_PAGE_SIZE)
          .offset((current - 1) * ADMIN_PAGE_SIZE);
        return paged(
          rows.map(toMemberRecord),
          countRow?.total ?? 0,
          current,
        );
      },

      async get(id) {
        const row = await loadMember(id);
        return row ? toMemberRecord(row) : undefined;
      },

      async update(id, fields, now) {
        const row = await loadMember(id);
        if (!row) throw new UserError("找不到这条社区成员档案。");
        await saveMember(row, fields, now);
      },

      async create(fields, now) {
        const profile: MemberProfile = {
          name: fields.name.trim(),
          discordId: fields.discordId.trim(),
          personality: fields.personality.trim(),
          background: fields.background?.trim() ?? "",
          preferences: fields.preferences?.trim() ?? "",
        };
        if (!profile.name || !profile.discordId || !profile.personality) {
          throw new UserError("名称、Discord ID 和性格特点都不能为空。");
        }
        const existing = await db
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.kind, "member"),
              eq(documents.authorId, profile.discordId),
            ),
          )
          .limit(1);
        if (existing[0]) {
          await saveMember(existing[0], profile, now);
          return existing[0].id;
        }
        const metadata = buildMemberMetadata({}, profile, "admin_create");
        return insertDocumentWithChunks(
          db,
          embedder,
          memberDraft(
            `discord_${profile.discordId}`,
            profile,
            metadata,
            now,
            now,
          ),
        );
      },
    },

    knowledge: {
      async search(q, page) {
        const current = normalizePage(page);
        const term = q.trim();
        const where = and(
          eq(documents.kind, "general"),
          term
            ? or(
                ilike(documents.title, `%${term}%`),
                ilike(documents.content, `%${term}%`),
              )
            : undefined,
        );
        const [countRow] = await db
          .select({ total: sql<number>`count(*)::int` })
          .from(documents)
          .where(where);
        const rows = await db
          .select()
          .from(documents)
          .where(where)
          .orderBy(asc(documents.id))
          .limit(ADMIN_PAGE_SIZE)
          .offset((current - 1) * ADMIN_PAGE_SIZE);
        return paged(
          rows.map(toKnowledgeRecord),
          countRow?.total ?? 0,
          current,
        );
      },

      async get(id) {
        const rows = await db
          .select()
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.kind, "general")))
          .limit(1);
        return rows[0] ? toKnowledgeRecord(rows[0]) : undefined;
      },

      async create(input, now) {
        const title = input.title.trim();
        const category = input.category.trim();
        const content = input.content.trim();
        if (!title || !category || !content) {
          throw new UserError("类别、标题和内容均不能为空。");
        }
        return insertDocumentWithChunks(db, embedder, {
          kind: "general",
          externalId: slugExternalId(title, now),
          title,
          content: formatGeneralContent(title, category, content),
          chunkSource: generalChunkSource(title, category, content),
          metadata: {
            category,
            source: "database",
            contributor_id: input.contributorId ?? null,
          },
          createdAt: now,
          updatedAt: now,
        });
      },

      async update(id, fields, now) {
        const rows = await db
          .select()
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.kind, "general")))
          .limit(1);
        const row = rows[0];
        if (!row) throw new UserError("找不到这条通用知识。");
        const current = toKnowledgeRecord(row);
        const title = (fields.title ?? current.title).trim();
        const category = (fields.category ?? current.category).trim();
        const content = (fields.content ?? current.content).trim();
        if (!title || !category || !content) {
          throw new UserError("类别、标题和内容均不能为空。");
        }
        const metadata = {
          ...readRecord(row.metadata),
          category,
          contributor_id:
            fields.contributorId ??
            readRecord(row.metadata)["contributor_id"] ??
            null,
        };
        await updateDocumentWithChunks(db, embedder, id, {
          kind: "general",
          externalId: row.externalId,
          title,
          content: formatGeneralContent(title, category, content),
          chunkSource: generalChunkSource(title, category, content),
          metadata,
          createdAt: row.createdAt,
          updatedAt: now,
        });
      },

      async remove(id) {
        await db
          .delete(documents)
          .where(and(eq(documents.id, id), eq(documents.kind, "general")));
      },
    },

    workEvents: {
      async list(page) {
        const current = normalizePage(page);
        const [countRow] = await db
          .select({ total: sql<number>`count(*)::int` })
          .from(workEvents);
        const rows = await db
          .select()
          .from(workEvents)
          .orderBy(asc(workEvents.id))
          .limit(ADMIN_PAGE_SIZE)
          .offset((current - 1) * ADMIN_PAGE_SIZE);
        return paged(rows.map(toWorkEventRecord), countRow?.total ?? 0, current);
      },

      async get(id) {
        const rows = await db
          .select()
          .from(workEvents)
          .where(eq(workEvents.id, id))
          .limit(1);
        return rows[0] ? toWorkEventRecord(rows[0]) : undefined;
      },

      async update(id, fields) {
        const rows = await db
          .select()
          .from(workEvents)
          .where(eq(workEvents.id, id))
          .limit(1);
        const row = rows[0];
        if (!row) throw new UserError("找不到这个工作事件。");
        const next = {
          name: (fields.name ?? row.name).trim(),
          description: (fields.description ?? row.description).trim(),
          rewardRangeMin: fields.rewardRangeMin ?? row.rewardRangeMin,
          rewardRangeMax: fields.rewardRangeMax ?? row.rewardRangeMax,
          goodEventDescription:
            fields.goodEventDescription !== undefined
              ? fields.goodEventDescription
              : row.goodEventDescription,
          goodEventModifier:
            fields.goodEventModifier !== undefined
              ? fields.goodEventModifier
              : row.goodEventModifier,
          badEventDescription:
            fields.badEventDescription !== undefined
              ? fields.badEventDescription
              : row.badEventDescription,
          badEventModifier:
            fields.badEventModifier !== undefined
              ? fields.badEventModifier
              : row.badEventModifier,
          enabled: fields.enabled ?? row.enabled,
        };
        if (!next.name || !next.description) {
          throw new UserError("事件名称和描述都不能为空。");
        }
        if (
          !Number.isInteger(next.rewardRangeMin) ||
          !Number.isInteger(next.rewardRangeMax) ||
          next.rewardRangeMin > next.rewardRangeMax
        ) {
          throw new UserError("基础奖励范围必须是整数，且最小值不能大于最大值。");
        }
        for (const modifier of [next.goodEventModifier, next.badEventModifier]) {
          if (modifier !== null && Math.abs(modifier) > 2.5) {
            throw new UserError("奖励倍率绝对值不能超过 2.5。");
          }
        }
        await db.update(workEvents).set(next).where(eq(workEvents.id, id));
      },
    },

    blacklist: {
      async ban(input) {
        const scope =
          input.guildId === null
            ? and(eq(blacklists.userId, input.userId), isNull(blacklists.guildId))
            : and(
                eq(blacklists.userId, input.userId),
                eq(blacklists.guildId, input.guildId),
              );
        const active = await db
          .select({ id: blacklists.id })
          .from(blacklists)
          .where(and(scope, gt(blacklists.expiresAt, input.now)))
          .limit(1);
        if (active.length > 0) {
          throw new UserError(
            input.guildId === null
              ? "该用户已经在全局黑名单中。"
              : "该用户已经在当前服务器的黑名单中。",
          );
        }
        const expiresAt = new Date(input.now.getTime() + input.minutes * 60_000);
        await db.transaction(async (tx) => {
          // 先清掉同范围的过期记录，避免部分唯一索引冲突。
          await tx.delete(blacklists).where(scope);
          await tx.insert(blacklists).values({
            userId: input.userId,
            guildId: input.guildId,
            expiresAt,
            createdAt: input.now,
          });
          await tx.insert(auditLog).values({
            userId: input.userId,
            action: "blacklist.ban",
            targetType: "user",
            targetId: input.userId,
            detail: {
              guildId: input.guildId,
              minutes: input.minutes,
              reason: input.reason,
            },
            createdAt: input.now,
          });
        });
      },

      async unban(userId, guildId) {
        const scope =
          guildId === null
            ? and(eq(blacklists.userId, userId), isNull(blacklists.guildId))
            : and(
                eq(blacklists.userId, userId),
                eq(blacklists.guildId, guildId),
              );
        const deleted = await db
          .delete(blacklists)
          .where(scope)
          .returning({ id: blacklists.id });
        return deleted.length > 0;
      },
    },

    cooldown: {
      async get(guildId, entityId) {
        const rows = await db
          .select()
          .from(channelSettings)
          .where(
            and(
              eq(channelSettings.guildId, guildId),
              eq(channelSettings.entityId, entityId),
            ),
          )
          .limit(1);
        const row = rows[0];
        if (!row) return undefined;
        return {
          guildId: row.guildId,
          entityId: row.entityId,
          entityType: row.entityType === "category" ? "category" : "channel",
          chatEnabled: row.chatEnabled,
          cooldownSeconds: row.cooldownSeconds,
          cooldownDuration: row.cooldownDuration,
          cooldownLimit: row.cooldownLimit,
        };
      },

      async set(guildId, entityId, entityType, value, now) {
        const fields = {
          entityType,
          chatEnabled: value.chatEnabled ?? null,
          cooldownSeconds: value.cooldownSeconds ?? null,
          cooldownDuration: value.cooldownDuration ?? null,
          cooldownLimit: value.cooldownLimit ?? null,
          updatedAt: now,
        };
        await db
          .insert(channelSettings)
          .values({ guildId, entityId, ...fields })
          .onConflictDoUpdate({
            target: [channelSettings.guildId, channelSettings.entityId],
            set: fields,
          });
      },
    },

    warmup: {
      async channels(guildId) {
        const rows = await db
          .select({ channelId: warmupChannels.channelId })
          .from(warmupChannels)
          .where(eq(warmupChannels.guildId, guildId))
          .orderBy(asc(warmupChannels.channelId));
        return rows.map((row) => row.channelId);
      },

      async setChannels(guildId, ids) {
        const unique = [...new Set(ids)];
        await db.transaction(async (tx) => {
          await tx
            .delete(warmupChannels)
            .where(eq(warmupChannels.guildId, guildId));
          if (unique.length > 0) {
            await tx
              .insert(warmupChannels)
              .values(unique.map((channelId) => ({ guildId, channelId })));
          }
        });
      },

      async enabled(guildId) {
        const rows = await db
          .select({ warmupEnabled: guildSettings.warmupEnabled })
          .from(guildSettings)
          .where(eq(guildSettings.guildId, guildId))
          .limit(1);
        return rows[0]?.warmupEnabled ?? true;
      },

      async setEnabled(guildId, value) {
        await db
          .insert(guildSettings)
          .values({ guildId, warmupEnabled: value })
          .onConflictDoUpdate({
            target: guildSettings.guildId,
            set: { warmupEnabled: value, updatedAt: new Date() },
          });
      },
    },

    switches: {
      async get() {
        const chat = await settings.getGlobal("chat_enabled");
        const feeding = await settings.getGlobal("feeding_command_enabled");
        const delay = await settings.getGlobal("reply_delay_seconds");
        const parsedDelay = delay === undefined ? 30 : Number.parseInt(delay, 10);
        return {
          chat: parseBoolean(chat, true),
          feeding: parseBoolean(feeding, true),
          replyDelay: Number.isFinite(parsedDelay) ? parsedDelay : 30,
        };
      },

      async set(key, value) {
        if (key === "replyDelay") {
          if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 120) {
            throw new UserError("❌ 请输入 0 到 120 之间的整数。");
          }
          await settings.setGlobal("reply_delay_seconds", String(value));
          return;
        }
        if (typeof value !== "boolean") {
          throw new UserError("开关值必须是布尔值。");
        }
        await settings.setGlobal(
          key === "chat" ? "chat_enabled" : "feeding_command_enabled",
          value ? "True" : "False",
        );
      },
    },

    tools: {
      async disabled() {
        return splitSettings(await settings.getGlobal("disabled_tools"));
      },

      async protected() {
        const stored = splitSettings(await settings.getGlobal("protected_tools"));
        return stored.length > 0 ? stored : [...DEFAULT_PROTECTED_TOOLS];
      },

      async setDisabled(names) {
        await settings.setGlobal("disabled_tools", splitSettings(names.join(",")).join(","));
      },

      async setProtected(names) {
        await settings.setGlobal("protected_tools", splitSettings(names.join(",")).join(","));
      },
    },

    memory: {
      async summary(userId) {
        const rows = await db
          .select({ metadata: documents.metadata })
          .from(documents)
          .where(
            and(eq(documents.kind, "member"), eq(documents.authorId, userId)),
          )
          .limit(1);
        const row = rows[0];
        if (!row) return undefined;
        return personalSummary(readRecord(row.metadata)) ?? undefined;
      },

      async setSummary(userId, text) {
        const rows = await db
          .select()
          .from(documents)
          .where(
            and(eq(documents.kind, "member"), eq(documents.authorId, userId)),
          )
          .limit(1);
        const row = rows[0];
        if (!row) throw new UserError("该用户还没有社区名片。");
        const metadata = {
          ...readRecord(row.metadata),
          personalSummary: text,
        };
        await db
          .update(documents)
          .set({ metadata, updatedAt: new Date() })
          .where(eq(documents.id, row.id));
      },
    },
  };
}
