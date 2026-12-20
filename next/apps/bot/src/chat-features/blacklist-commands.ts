import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { AdminService } from "@bg/admin";
import { UserError } from "@bg/core";
import type { Feature } from "../features.ts";

export interface BlacklistCommandDeps {
  admin: AdminService;
  developerIds: readonly string[];
}

/** /封禁 /解封：仅开发者可执行；manage_guild 只控制谁能在列表里看到命令。 */
export function createBlacklistCommands(deps: BlacklistCommandDeps): Feature {
  const developers = new Set(deps.developerIds);

  async function guarded(interaction: ChatInputCommandInteraction, run: () => Promise<string>): Promise<void> {
    if (!developers.has(interaction.user.id)) {
      await interaction.reply({ content: "你没有权限使用此命令。", flags: MessageFlags.Ephemeral });
      return;
    }
    try {
      await interaction.reply({ content: await run(), flags: MessageFlags.Ephemeral });
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      await interaction.reply({ content: error.message, flags: MessageFlags.Ephemeral });
    }
  }

  const userId = (interaction: ChatInputCommandInteraction) => {
    const id = interaction.options.getString("user_id", true).trim();
    if (!/^\d{15,20}$/.test(id)) throw new UserError("请输入有效的用户ID。");
    return id;
  };

  return {
    name: "blacklist",
    commands: [
      {
        data: new SlashCommandBuilder()
          .setName("封禁")
          .setDescription("把用户加入黑名单")
          .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
          .addStringOption((o) => o.setName("user_id").setDescription("用户 ID").setRequired(true))
          .addIntegerOption((o) => o.setName("duration_minutes").setDescription("封禁分钟数").setRequired(true).setMinValue(1))
          .addStringOption((o) => o.setName("reason").setDescription("原因"))
          .addBooleanOption((o) => o.setName("global_ban").setDescription("全局封禁")),
        execute: (interaction) =>
          guarded(interaction, async () => {
            const global = interaction.options.getBoolean("global_ban") ?? false;
            await deps.admin.blacklist.ban({
              userId: userId(interaction),
              guildId: global ? null : interaction.guildId,
              minutes: interaction.options.getInteger("duration_minutes", true),
              reason: interaction.options.getString("reason") ?? "无",
              now: new Date(),
            });
            return global ? "已加入全局黑名单" : "已加入本服务器黑名单";
          }),
      },
      {
        data: new SlashCommandBuilder()
          .setName("解封")
          .setDescription("把用户移出黑名单")
          .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
          .addStringOption((o) => o.setName("user_id").setDescription("用户 ID").setRequired(true))
          .addBooleanOption((o) => o.setName("global_ban").setDescription("解除全局封禁")),
        execute: (interaction) =>
          guarded(interaction, async () => {
            const global = interaction.options.getBoolean("global_ban") ?? false;
            const removed = await deps.admin.blacklist.unban(userId(interaction), global ? null : interaction.guildId);
            if (!removed) return global ? "不在全局黑名单中" : "不在当前服务器的黑名单中";
            return "已移除";
          }),
      },
    ],
  };
}
