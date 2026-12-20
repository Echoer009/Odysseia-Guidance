import { EmbedBuilder, type Client, type MessageReaction, type PartialMessageReaction, type User, type PartialUser } from "discord.js";
import type { ReviewEntryType, ReviewService, ReviewState } from "@bg/admin";
import { logger } from "@bg/core";
import type { Feature } from "../features.ts";

export interface ReviewPost {
  type: ReviewEntryType;
  authorId: string;
  title: string;
  body: string;
}

const TYPE_LABEL: Record<ReviewEntryType, string> = {
  general_knowledge: "知识纸条",
  community_member: "社区名片",
  work_event: "拉皮条",
};

const APPROVE = "✅";
const REJECT = "❌";

/**
 * 投稿的公开投票：发一条带 ✅/❌ 的消息，反应即投票，一人一票（改投覆盖）。
 * 计票、阈值、到期结算、退款都在 ReviewService；这里只负责消息。
 */
export function createReviewVote(deps: { review: ReviewService; client: Client }) {
  async function settle(state: ReviewState): Promise<void> {
    if (state.status === "pending" || !state.messageId) return;
    const channel = await deps.client.channels.fetch(state.channelId);
    if (!channel?.isTextBased()) return;
    const message = await channel.messages.fetch(state.messageId);
    const embed = EmbedBuilder.from(message.embeds[0]!)
      .setColor(state.status === "approved" ? 0x57f287 : 0xed4245)
      .setFooter({ text: `${state.status === "approved" ? "已通过" : "未通过，已退款"} · ${APPROVE} ${state.approvals}　${REJECT} ${state.rejections}` });
    await message.edit({ embeds: [embed] });
    await message.reactions.removeAll();
  }

  return {
    async post(pendingId: number, channelId: string, post: ReviewPost): Promise<void> {
      const rules = deps.review.config(post.type);
      const channel = await deps.client.channels.fetch(channelId);
      if (!channel?.isSendable()) throw new Error(`投票频道不可发送: ${channelId}`);
      const message = await channel.send({
        embeds: [
          new EmbedBuilder()
            .setTitle(`📮 ${TYPE_LABEL[post.type]}：${post.title}`.slice(0, 256))
            .setDescription(`<@${post.authorId}> 投稿\n\n${post.body}`.slice(0, 4000))
            .setFooter({
              text: `${rules.reviewDurationMinutes} 分钟内 ${APPROVE} 满 ${rules.approvalThreshold} 票通过，满 ${rules.instantApprovalThreshold} 票立即通过；${REJECT} 满 ${rules.rejectionThreshold} 票否决`,
            }),
        ],
        allowedMentions: { users: [] },
      });
      await deps.review.attachMessage(pendingId, {
        messageId: message.id,
        channelId: message.channelId,
        guildId: message.guildId ?? "",
      });
      await message.react(APPROVE);
      await message.react(REJECT);
    },

    /** 定时调用：到期的投稿按票数结算并更新消息。 */
    async expire(now: Date): Promise<void> {
      for (const state of await deps.review.expire(now)) {
        await settle(state).catch((error: unknown) => {
          logger.warn({ err: error, pendingId: state.pendingId }, "更新投票消息失败");
        });
      }
    },

    feature: {
      name: "review_vote",
      async onReactionAdd(reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser) {
        const emoji = reaction.emoji.name;
        if (emoji !== APPROVE && emoji !== REJECT) return;
        const pendingId = await deps.review.findByMessage(reaction.message.id);
        if (pendingId === undefined) return;
        const state = await deps.review.vote(pendingId, user.id, emoji === APPROVE, new Date());
        await settle(state);
      },
    } satisfies Feature,
  };
}
