import { GuildMember } from "discord.js";
import type { PanelContext, PanelInteraction } from "./types.ts";

export interface PanelIdentityConfig {
  developerIds: readonly string[];
  adminRoleIds: readonly string[];
}

/** 从交互里取出页面需要的身份与位置事实。 */
export function createPanelContextFactory(config: PanelIdentityConfig) {
  const developers = new Set(config.developerIds);
  const adminRoles = new Set(config.adminRoleIds);

  return async (interaction: PanelInteraction): Promise<PanelContext> => {
    const member = interaction.member instanceof GuildMember ? interaction.member : undefined;
    const isDeveloper = developers.has(interaction.user.id);
    const channel = interaction.channel;
    const thread =
      channel?.isThread() && channel.ownerId && channel.parentId
        ? { id: channel.id, ownerId: channel.ownerId, parentId: channel.parentId }
        : undefined;
    return {
      client: interaction.client,
      userId: interaction.user.id,
      displayName: member?.displayName ?? interaction.user.displayName,
      avatarUrl: (member ?? interaction.user).displayAvatarURL(),
      member,
      guildId: interaction.guildId ?? undefined,
      channelId: interaction.channelId ?? "",
      thread,
      isDeveloper,
      isAdmin: isDeveloper || (member?.roles.cache.some((role) => adminRoles.has(role.id)) ?? false),
      now: new Date(),
    };
  };
}
