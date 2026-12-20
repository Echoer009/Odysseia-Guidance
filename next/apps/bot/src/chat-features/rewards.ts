import type { AnyThreadChannel, Message } from "discord.js";
import type { EconomyService } from "@bg/economy";
import type { Feature } from "../features.ts";

export interface RewardsDeps {
  economy: Pick<EconomyService, "rewards">;
  /** 旧 COIN_REWARD_GUILD_IDS：在这些服务器发新帖才奖励。 */
  guildIds: readonly string[];
}

export interface Rewards {
  feature: Feature;
  /** bot.ts 只对真正新建的帖子调用 */
  onThreadCreate(thread: AnyThreadChannel): Promise<void>;
}

export function createRewards(deps: RewardsDeps): Rewards {
  const guildIds = new Set(deps.guildIds);

  return {
    feature: {
      name: "rewards",
      async onMessage(message: Message): Promise<void> {
        if (message.author.bot) return;
        if (!message.inGuild()) return;
        await deps.economy.rewards.dailyMessage(message.author.id, new Date());
      },
    },

    async onThreadCreate(thread): Promise<void> {
      if (!guildIds.has(thread.guildId)) return;
      if (!thread.ownerId) return;
      // 旧 handle_new_thread_reward 会跳过机器人发的帖子；这里排除 bot 自己。
      if (thread.ownerId === thread.client.user?.id) return;
      await deps.economy.rewards.forumPost(
        thread.ownerId,
        thread.parent?.name ?? "未知频道",
        new Date(),
      );
    },
  };
}
