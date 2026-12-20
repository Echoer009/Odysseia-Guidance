import { and, eq, lte } from "drizzle-orm";
import type { Embedder } from "@bg/core";
import { UserError } from "@bg/core";
import {
  documents,
  pendingSubmissions,
  workEvents,
  type Db,
} from "@bg/db";
import type { SubmissionEconomy } from "./economy.ts";
import {
  formatGeneralContent,
  formatMemberContent,
  generalChunkSource,
  insertDocumentWithChunks,
  memberChunkSource,
  updateDocumentWithChunks,
  type DocumentDraft,
  type MemberProfile,
} from "./knowledge.ts";

export interface ReviewRules {
  reviewDurationMinutes: number;
  approvalThreshold: number;
  instantApprovalThreshold: number;
  rejectionThreshold: number;
  voteEmoji: string;
  rejectEmoji: string;
}

export interface ReviewSettings {
  review_settings: ReviewRules;
  personal_profile_review_settings: ReviewRules;
  work_event_review_settings: ReviewRules;
}

/** 旧 WORLD_BOOK_CONFIG 三套默认阈值。 */
export const DEFAULT_REVIEW_SETTINGS: ReviewSettings = {
  review_settings: {
    reviewDurationMinutes: 5,
    approvalThreshold: 3,
    instantApprovalThreshold: 10,
    rejectionThreshold: 5,
    voteEmoji: "✅",
    rejectEmoji: "❌",
  },
  personal_profile_review_settings: {
    reviewDurationMinutes: 5,
    approvalThreshold: 2,
    instantApprovalThreshold: 8,
    rejectionThreshold: 3,
    voteEmoji: "✅",
    rejectEmoji: "❌",
  },
  work_event_review_settings: {
    reviewDurationMinutes: 5,
    approvalThreshold: 2,
    instantApprovalThreshold: 3,
    rejectionThreshold: 3,
    voteEmoji: "✅",
    rejectEmoji: "❌",
  },
};

export type ReviewEntryType =
  | "general_knowledge"
  | "community_member"
  | "work_event";

export type ReviewStatus = "pending" | "approved" | "rejected";

export interface ReviewState {
  pendingId: number;
  /** 投票消息位置；Discord 层回填前为空串 */
  messageId: string;
  channelId: string;
  status: ReviewStatus;
  approvals: number;
  rejections: number;
}

export interface ReviewService {
  config(type: ReviewEntryType): ReviewRules;
  vote(
    pendingId: number,
    voterId: string,
    approve: boolean,
    now: Date,
  ): Promise<ReviewState>;
  expire(now: Date): Promise<ReviewState[]>;
  approve(pendingId: number, now: Date): Promise<void>;
  /** Discord 层发出投票消息后回填位置，反应事件再凭消息 id 找回投稿。 */
  attachMessage(pendingId: number, at: { messageId: string; channelId: string; guildId: string }): Promise<void>;
  findByMessage(messageId: string): Promise<number | undefined>;
}

export interface ReviewDeps {
  db: Db;
  embedder: Embedder;
  settings: ReviewSettings;
  /** 否决时按旧逻辑自动退款 */
  economy: Pick<SubmissionEconomy, "refund">;
}

const REVIEW_KEY = "_review";

type Data = Record<string, unknown>;

function readString(data: Data, key: string): string | undefined {
  const value = data[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readNumber(data: Data, key: string): number | undefined {
  const value = data[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readVotes(data: Data): Record<string, boolean> {
  const review = data[REVIEW_KEY];
  if (!review || typeof review !== "object") return {};
  if (!("votes" in review)) return {};
  const votes = review.votes;
  if (!votes || typeof votes !== "object") return {};
  const result: Record<string, boolean> = {};
  for (const [voterId, value] of Object.entries(votes)) {
    if (typeof value === "boolean") result[voterId] = value;
  }
  return result;
}

function countVotes(votes: Record<string, boolean>): {
  approvals: number;
  rejections: number;
} {
  let approvals = 0;
  let rejections = 0;
  for (const approve of Object.values(votes)) {
    if (approve) approvals += 1;
    else rejections += 1;
  }
  return { approvals, rejections };
}

function readPersonalSummary(
  metadata: Record<string, unknown> | undefined,
): string | null {
  const summary = metadata?.["personalSummary"];
  return typeof summary === "string" ? summary : null;
}

function stripReview(data: Data): Data {
  const copy: Data = {};
  for (const [key, value] of Object.entries(data)) {
    if (key !== REVIEW_KEY) copy[key] = value;
  }
  return copy;
}

export function rulesFor(
  type: string,
  settings: ReviewSettings,
): ReviewRules {
  if (type === "community_member") {
    return settings.personal_profile_review_settings;
  }
  if (type === "work_event") return settings.work_event_review_settings;
  return settings.review_settings;
}

function memberProfile(data: Data, proposerId: string): MemberProfile {
  const name = readString(data, "name") ?? "";
  const discordId = readString(data, "discord_id") ?? proposerId;
  const personality = readString(data, "personality") ?? "";
  if (!name || !personality) {
    throw new UserError("名片缺少名称或性格特点，无法通过审核。");
  }
  return {
    name,
    discordId,
    personality,
    background: readString(data, "background"),
    preferences: readString(data, "preferences"),
  };
}

function generalDraft(
  row: typeof pendingSubmissions.$inferSelect,
  data: Data,
): DocumentDraft {
  const title =
    readString(data, "title") ?? readString(data, "name") ?? "无标题";
  const category =
    readString(data, "category_name") ??
    readString(data, "category") ??
    "通用知识";
  const content =
    readString(data, "content_text") ??
    readString(data, "content") ??
    readString(data, "description");
  if (!content) throw new UserError("知识条目缺少内容，无法通过审核。");
  return {
    kind: "general",
    externalId: `pending_${row.id}`,
    title,
    content: formatGeneralContent(title, category, content),
    chunkSource: generalChunkSource(title, category, content),
    metadata: {
      category,
      source: "community_submission",
      contributor_id: row.proposerId,
      original_submission: stripReview(data),
    },
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
  };
}

async function memberDraft(
  db: Db,
  row: typeof pendingSubmissions.$inferSelect,
  data: Data,
): Promise<DocumentDraft> {
  const profile = memberProfile(data, row.proposerId);
  const existing = await db
    .select({ id: documents.id, externalId: documents.externalId, metadata: documents.metadata })
    .from(documents)
    .where(
      and(
        eq(documents.kind, "member"),
        eq(documents.authorId, profile.discordId),
      ),
    )
    .limit(1);
  const metadata = {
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
      source: "community_submission",
      contributor_id: row.proposerId,
      original_submission: stripReview(data),
    },
    personalSummary: readPersonalSummary(existing[0]?.metadata),
    messageCount: 0,
    status: "approved",
  };
  return {
    kind: "member",
    externalId: existing[0]?.externalId ?? `pending_${row.id}`,
    title: profile.name,
    content: formatMemberContent(profile),
    chunkSource: memberChunkSource(profile),
    authorId: profile.discordId,
    metadata,
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
  };
}

function workEventValues(
  row: typeof pendingSubmissions.$inferSelect,
  data: Data,
  now: Date,
) {
  const name = readString(data, "name");
  const description = readString(data, "description");
  const min = readNumber(data, "reward_range_min");
  const max = readNumber(data, "reward_range_max");
  if (!name || !description || min === undefined || max === undefined) {
    throw new UserError("自定义事件缺少必要字段，无法通过审核。");
  }
  return {
    eventType: readString(data, "event_type") ?? "sell_body",
    name,
    description,
    rewardRangeMin: Math.trunc(min),
    rewardRangeMax: Math.trunc(max),
    goodEventDescription: readString(data, "good_event_description") ?? null,
    goodEventModifier: readNumber(data, "good_event_modifier") ?? null,
    badEventDescription: readString(data, "bad_event_description") ?? null,
    badEventModifier: readNumber(data, "bad_event_modifier") ?? null,
    enabled: true,
    createdBy: readString(data, "contributor_id") ?? row.proposerId,
    createdAt: now,
  };
}

export function createReview(deps: ReviewDeps): ReviewService {
  const { db, embedder, settings, economy } = deps;

  const stateOf = (
    row: typeof pendingSubmissions.$inferSelect,
  ): ReviewState => {
    const counts = countVotes(readVotes(row.data));
    return {
      pendingId: row.id,
      messageId: row.messageId,
      channelId: row.channelId,
      status: row.status as ReviewStatus,
      approvals: counts.approvals,
      rejections: counts.rejections,
    };
  };

  const refund = async (
    row: typeof pendingSubmissions.$inferSelect,
    now: Date,
  ): Promise<void> => {
    const purchase = row.data["purchase_info"];
    if (!purchase || typeof purchase !== "object") return;
    const price = "price" in purchase ? purchase.price : undefined;
    if (typeof price !== "number" || price <= 0) return;
    await economy.refund(
      row.proposerId,
      price,
      `审核未通过自动退款 (审核ID: ${row.id})`,
      now,
    );
  };

  const reject = async (
    row: typeof pendingSubmissions.$inferSelect,
    now: Date,
  ): Promise<boolean> => {
    const updated = await db
      .update(pendingSubmissions)
      .set({ status: "rejected" })
      .where(
        and(
          eq(pendingSubmissions.id, row.id),
          eq(pendingSubmissions.status, "pending"),
        ),
      )
      .returning({ id: pendingSubmissions.id });
    if (updated.length === 0) return false;
    await refund(row, now);
    return true;
  };

  const approve = async (pendingId: number, now: Date): Promise<void> => {
    // 先把状态从 pending 抢成 approved：并发的两张“立即通过”票只有一张会落库。
    const [row] = await db
      .update(pendingSubmissions)
      .set({ status: "approved" })
      .where(and(eq(pendingSubmissions.id, pendingId), eq(pendingSubmissions.status, "pending")))
      .returning();
    if (!row) {
      const [current] = await db
        .select({ status: pendingSubmissions.status })
        .from(pendingSubmissions)
        .where(eq(pendingSubmissions.id, pendingId))
        .limit(1);
      if (!current) throw new UserError("找不到这个投稿。");
      if (current.status === "approved") return;
      throw new UserError("这个投稿已经被否决了。");
    }
    try {
      await publish(row, now);
    } catch (error) {
      await db
        .update(pendingSubmissions)
        .set({ status: "pending" })
        .where(eq(pendingSubmissions.id, pendingId));
      throw error;
    }
  };

  const publish = async (row: typeof pendingSubmissions.$inferSelect, now: Date): Promise<void> => {

    if (row.entryType === "work_event") {
      await db.insert(workEvents).values(workEventValues(row, row.data, now));
    } else if (row.entryType === "community_member") {
      const draft = await memberDraft(db, row, row.data);
      const existing = await db
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(eq(documents.kind, "member"), eq(documents.authorId, draft.authorId!)),
        )
        .limit(1);
      if (existing[0]) {
        await updateDocumentWithChunks(db, embedder, existing[0].id, draft);
      } else {
        await insertDocumentWithChunks(db, embedder, draft);
      }
    } else if (row.entryType === "general_knowledge") {
      const draft = generalDraft(row, row.data);
      const existing = await db
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.kind, "general"),
            eq(documents.externalId, draft.externalId),
          ),
        )
        .limit(1);
      if (existing[0]) {
        await updateDocumentWithChunks(db, embedder, existing[0].id, draft);
      } else {
        await insertDocumentWithChunks(db, embedder, draft);
      }
    } else {
      throw new Error(`不支持的投稿类型: ${row.entryType}`);
    }
  };

  return {
    config(type) {
      return { ...rulesFor(type, settings) };
    },

    async vote(pendingId, voterId, approveVote, now) {
      const result = await db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(pendingSubmissions)
          .where(eq(pendingSubmissions.id, pendingId))
          .limit(1)
          .for("update");
        const row = rows[0];
        if (!row) throw new UserError("找不到这个投稿。");
        if (row.status !== "pending") return { row, changed: false };

        const votes = readVotes(row.data);
        votes[voterId] = approveVote;
        const data = {
          ...row.data,
          [REVIEW_KEY]: { votes },
        };
        await tx
          .update(pendingSubmissions)
          .set({ data })
          .where(eq(pendingSubmissions.id, pendingId));
        return { row: { ...row, data }, changed: true };
      });

      const state = stateOf(result.row);
      if (!result.changed) return state;

      const rules = rulesFor(result.row.entryType, settings);
      if (state.approvals >= rules.instantApprovalThreshold) {
        await approve(pendingId, now);
        return { ...state, status: "approved" };
      }
      if (state.rejections >= rules.rejectionThreshold) {
        const changed = await reject(result.row, now);
        if (!changed) {
          const [fresh] = await db
            .select()
            .from(pendingSubmissions)
            .where(eq(pendingSubmissions.id, pendingId))
            .limit(1);
          if (fresh) return stateOf(fresh);
        }
        return { ...state, status: "rejected" };
      }
      return state;
    },

    async expire(now) {
      const rows = await db
        .select()
        .from(pendingSubmissions)
        .where(
          and(
            eq(pendingSubmissions.status, "pending"),
            lte(pendingSubmissions.expiresAt, now),
          ),
        );
      const states: ReviewState[] = [];
      for (const row of rows) {
        const state = stateOf(row);
        const rules = rulesFor(row.entryType, settings);
        if (state.approvals >= rules.approvalThreshold) {
          await approve(row.id, now);
          states.push({ ...state, status: "approved" });
        } else {
          await reject(row, now);
          states.push({ ...state, status: "rejected" });
        }
      }
      return states;
    },

    approve,

    async attachMessage(pendingId, at) {
      await db
        .update(pendingSubmissions)
        .set({ messageId: at.messageId, channelId: at.channelId, guildId: at.guildId })
        .where(eq(pendingSubmissions.id, pendingId));
    },

    async findByMessage(messageId) {
      const [row] = await db
        .select({ id: pendingSubmissions.id })
        .from(pendingSubmissions)
        .where(eq(pendingSubmissions.messageId, messageId))
        .limit(1);
      return row?.id;
    },
  };
}
