import { UserError } from "@bg/core";
import type { Embedder } from "@bg/core";
import { pendingSubmissions, type Db } from "@bg/db";
import type { SubmissionEconomy } from "./economy.ts";
import {
  formatGeneralContent,
  generalChunkSource,
  insertDocumentWithChunks,
  type DocumentDraft,
} from "./knowledge.ts";
import {
  DEFAULT_REVIEW_SETTINGS,
  rulesFor,
  type ReviewEntryType,
  type ReviewSettings,
} from "./review.ts";

export const WORLD_BOOK_CATEGORIES = [
  "社区信息",
  "社区文化",
  "社区大事件",
  "俚语",
  "社区知识",
] as const;

export interface ProfileSubmissionInput {
  userId: string;
  userName: string;
  name: string;
  personality: string;
  background?: string;
  preferences?: string;
  price: number;
  now: Date;
}

export interface WorldBookSubmissionInput {
  userId: string;
  userName: string;
  category: string;
  title: string;
  content: string;
  price: number;
  now: Date;
  direct: boolean;
}

export interface WorkEventSubmissionInput {
  userId: string;
  userName: string;
  name: string;
  description: string;
  rewardMin: number;
  rewardMax: number;
  good?: { text: string; modifier: number };
  bad?: { text: string; modifier: number };
  now: Date;
}

export interface SubmissionsDeps {
  db: Db;
  embedder: Embedder;
  economy: SubmissionEconomy;
  /** 旧 review.config 的三套阈值；未传入用 WORLD_BOOK_CONFIG 默认值。 */
  settings?: ReviewSettings;
}

export interface SubmissionsService {
  profile(input: ProfileSubmissionInput): Promise<number>;
  worldBook(input: WorldBookSubmissionInput): Promise<number | "added">;
  workEvent(input: WorkEventSubmissionInput): Promise<number>;
}

type Data = Record<string, unknown>;

function requirePrice(price: number): void {
  if (!Number.isInteger(price) || price < 0) {
    throw new UserError("价格无效。");
  }
}

function directExternalId(title: string, now: Date): string {
  const clean = title
    .replace(/[^\w\u4e00-\u9fff]/g, "_")
    .slice(0, 50);
  return `${clean || "knowledge"}_${now.getTime()}`;
}

export function createSubmissions(deps: SubmissionsDeps): SubmissionsService {
  const { db, embedder, economy, settings = DEFAULT_REVIEW_SETTINGS } = deps;

  const insertPending = async (
    entryType: ReviewEntryType,
    data: Data,
    proposerId: string,
    now: Date,
  ): Promise<number> => {
    const rules = rulesFor(entryType, settings);
    const [row] = await db
      .insert(pendingSubmissions)
      .values({
        entryType,
        data,
        // 投票消息在 Discord 层创建；服务层拿不到 message/channel/guild。
        messageId: "",
        channelId: "",
        guildId: "",
        proposerId,
        status: "pending",
        createdAt: now,
        expiresAt: new Date(
          now.getTime() + rules.reviewDurationMinutes * 60_000,
        ),
      })
      .returning({ id: pendingSubmissions.id });
    return row!.id;
  };

  return {
    async profile(input) {
      const name = input.name.trim();
      const personality = input.personality.trim();
      if (!name || !personality) {
        throw new UserError("❌ 名称和性格特点不能为空，本次提交无效。");
      }
      requirePrice(input.price);
      if (input.price > 0) {
        await economy.charge(
          input.userId,
          input.price,
          "购买个人档案",
          input.now,
        );
      }

      const data: Data = {
        name,
        personality,
        background: input.background?.trim() ?? "",
        preferences: input.preferences?.trim() ?? "",
        discord_id: input.userId,
        discord_number_id: input.userId,
        uploaded_by: input.userId,
        uploaded_by_name: input.userName,
        source: "community_submission",
        purchase_info: { price: input.price },
      };
      try {
        return await insertPending(
          "community_member",
          data,
          input.userId,
          input.now,
        );
      } catch (error) {
        if (input.price > 0) {
          await economy.refund(
            input.userId,
            input.price,
            "个人档案提交审核失败自动退款",
            input.now,
          );
        }
        throw error;
      }
    },

    async worldBook(input) {
      const category = input.category.trim();
      const title = input.title.trim();
      const content = input.content.trim();
      if (!(WORLD_BOOK_CATEGORIES as readonly string[]).includes(category)) {
        throw new UserError(
          `无效的类别。请从以下选项中选择: ${WORLD_BOOK_CATEGORIES.join(", ")}`,
        );
      }
      if (!title || !content) {
        throw new UserError("类别、标题和内容均不能为空。");
      }
      requirePrice(input.price);

      // 旧版先扣款后校验，校验失败也不退款；这里先校验再扣款。
      if (input.price > 0) {
        await economy.charge(input.userId, input.price, "购买知识纸条", input.now);
      }

      if (input.direct) {
        const draft: DocumentDraft = {
          kind: "general",
          externalId: directExternalId(title, input.now),
          title,
          content: formatGeneralContent(title, category, content),
          chunkSource: generalChunkSource(title, category, content),
          metadata: {
            category,
            source: "developer",
            contributor_id: input.userId,
            contributor_name: input.userName,
          },
          createdAt: input.now,
          updatedAt: input.now,
        };
        try {
          await insertDocumentWithChunks(db, embedder, draft);
        } catch (error) {
          if (input.price > 0) {
            await economy.refund(
              input.userId,
              input.price,
              "知识纸条提交失败自动退款",
              input.now,
            );
          }
          throw error;
        }
        return "added";
      }

      const data: Data = {
        category_name: category,
        title,
        name: title,
        content_text: content,
        contributor_id: input.userId,
        contributor_name: input.userName,
        purchase_info: { price: input.price },
      };
      try {
        return await insertPending(
          "general_knowledge",
          data,
          input.userId,
          input.now,
        );
      } catch (error) {
        if (input.price > 0) {
          await economy.refund(
            input.userId,
            input.price,
            "知识纸条提交失败自动退款",
            input.now,
          );
        }
        throw error;
      }
    },

    async workEvent(input) {
      const name = input.name.trim();
      const description = input.description.trim();
      if (!name || !description) {
        throw new UserError("❌ 服务项目和服务描述均不能为空。");
      }
      if (
        !Number.isInteger(input.rewardMin) ||
        !Number.isInteger(input.rewardMax) ||
        input.rewardMin < 200 ||
        input.rewardMax > 500 ||
        input.rewardMin > 500 ||
        input.rewardMax < 200
      ) {
        throw new UserError(
          "❌ **错误**: 基础肉金的最小和最大值都必须在 200 到 500 之间。",
        );
      }
      if (input.rewardMin > input.rewardMax) {
        throw new UserError("❌ **错误**: 基础肉金的最小值不能大于最大值。");
      }
      if (input.good && Math.abs(input.good.modifier) > 2.5) {
        throw new UserError("❌ **格式或数值错误**: “客人很满意”的奖励倍率绝对值不能超过 2.5。");
      }
      if (input.bad && Math.abs(input.bad.modifier) > 2.5) {
        throw new UserError("❌ **格式或数值错误**: “服务翻车了”的奖励倍率绝对值不能超过 2.5。");
      }

      const data: Data = {
        event_type: "sell_body",
        name,
        description,
        reward_range_min: input.rewardMin,
        reward_range_max: input.rewardMax,
        good_event_description: input.good?.text.trim() || null,
        good_event_modifier: input.good?.modifier ?? null,
        bad_event_description: input.bad?.text.trim() || null,
        bad_event_modifier: input.bad?.modifier ?? null,
        contributor_id: input.userId,
        contributor_name: input.userName,
      };
      return insertPending("work_event", data, input.userId, input.now);
    },
  };
}
