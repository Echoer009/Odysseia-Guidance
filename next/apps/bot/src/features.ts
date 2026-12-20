import type {
  ChatInputCommandInteraction,
  Client,
  Interaction,
  GuildMember,
  Message,
  MessageReaction,
  PartialGuildMember,
  PartialMessageReaction,
  PartialUser,
  User,
  MessageComponentInteraction,
  ModalSubmitInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import { logger } from "@bg/core";

export interface SlashCommand {
  guildIds?: readonly string[];
  /** 任意 SlashCommandBuilder 变体（含子命令构建器），启动时注册为服务器级命令 */
  data: { name: string; toJSON(): RESTPostAPIChatInputApplicationCommandsJSONBody };
  execute(interaction: ChatInputCommandInteraction): Promise<void>;
}

export interface ComponentHandler {
  /** 前缀匹配，例如 "shop:"；启动时禁止互相重叠 */
  customIdPrefix: string;
  execute(
    interaction: MessageComponentInteraction | ModalSubmitInteraction,
  ): Promise<void>;
}

/**
 * 后续波次的经济、游戏等功能都实现这个接口。
 * onMessage 不处理 AI 回复，只做发帖奖励之类的副作用。
 */
export interface Feature {
  name: string;
  commands?: readonly SlashCommand[];
  components?: readonly ComponentHandler[];
  onMessage?(message: Message): Promise<void>;
  onReady?(client: Client): Promise<void>;
  /** 服务器成员信息变化（身份组等）；需要 GuildMembers 特权 intent。 */
  onMemberUpdate?(before: GuildMember | PartialGuildMember, after: GuildMember): Promise<void>;
  /** 有人在消息上加了反应（不含 bot 自己）；反应与消息可能是 partial，需要的话自行 fetch。 */
  onReactionAdd?(reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser): Promise<void>;
}

export interface PreparedFeatures {
  commands: readonly SlashCommand[];
  components: readonly ComponentHandler[];
}

/**
 * 启动时校验并拍平。命令重名或 customId 前缀互相包含时直接抛错，
 * 避免运行时按顺序碰运气分发。
 */
export function prepareFeatures(features: readonly Feature[]): PreparedFeatures {
  const commands: SlashCommand[] = [];
  const components: ComponentHandler[] = [];
  const commandNames = new Map<string, string>();

  for (const feature of features) {
    for (const command of feature.commands ?? []) {
      const name = command.data.name;
      const owner = commandNames.get(name);
      if (owner !== undefined) {
        throw new Error(
          `斜杠命令重名: /${name}（${owner} 与 ${feature.name}）`,
        );
      }
      commandNames.set(name, feature.name);
      commands.push(command);
    }

    for (const handler of feature.components ?? []) {
      if (!handler.customIdPrefix) {
        throw new Error(`功能 ${feature.name} 注册了空的 customId 前缀`);
      }
      for (const existing of components) {
        if (
          existing.customIdPrefix.startsWith(handler.customIdPrefix) ||
          handler.customIdPrefix.startsWith(existing.customIdPrefix)
        ) {
          throw new Error(
            `customId 前缀冲突: "${existing.customIdPrefix}" 与 "${handler.customIdPrefix}"`,
          );
        }
      }
      components.push(handler);
    }
  }

  return { commands, components };
}

/** 把命令注册为 allowlist 内每个服务器的 guild 命令；allowlist 为空时注册到所有已加入服务器。 */
export async function registerCommands(
  client: Client,
  features: readonly Feature[],
  guildAllowlist: readonly string[],
): Promise<void> {
  const { commands } = prepareFeatures(features);
  if (commands.length === 0) return;

  const guildIds =
    guildAllowlist.length > 0
      ? [...guildAllowlist]
      : [...client.guilds.cache.keys()];

  // A scoped release must not replace the other guilds' existing command sets.
  const bootstrap = await Bun.file('/run/world-bootstrap/only-world').exists();
  for (const guildId of guildIds) {
    const visible = commands.filter(c => !c.guildIds || c.guildIds.includes(guildId));
    if (bootstrap && !visible.some(c => c.guildIds && c.data.name === '世界')) continue;
    const guild =
      client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId));
    if (bootstrap) {
      const world = visible.find(c => c.guildIds?.includes(guildId) && c.data.name === '世界');
      if (world) await guild.commands.create(world.data.toJSON());
    } else {
      await guild.commands.set(visible.map(c => c.data.toJSON()));
    }
  }
}

export function createInteractionDispatcher(
  features: readonly Feature[],
): (interaction: Interaction) => Promise<void> {
  const { commands, components } = prepareFeatures(features);

  return async (interaction: Interaction): Promise<void> => {
    if (interaction.isChatInputCommand()) {
      const command = commands.find(
        (candidate) => candidate.data.name === interaction.commandName,
      );
      if (!command) {
        logger.warn({ command: interaction.commandName }, "收到未注册的斜杠命令");
        return;
      }
      await command.execute(interaction);
      return;
    }

    if (interaction.isMessageComponent()) {
      const handler = components.find((candidate) =>
        interaction.customId.startsWith(candidate.customIdPrefix),
      );
      if (!handler) {
        logger.warn({ customId: interaction.customId }, "收到未注册的组件交互");
        return;
      }
      await handler.execute(interaction);
      return;
    }

    if (interaction.isModalSubmit()) {
      const handler = components.find((candidate) =>
        interaction.customId.startsWith(candidate.customIdPrefix),
      );
      if (!handler) {
        logger.warn({ customId: interaction.customId }, "收到未注册的弹窗交互");
        return;
      }
      await handler.execute(interaction);
    }
  };
}

export async function runReadyHooks(
  features: readonly Feature[],
  client: Client,
): Promise<void> {
  for (const feature of features) {
    if (feature.onReady) await feature.onReady(client);
  }
}
