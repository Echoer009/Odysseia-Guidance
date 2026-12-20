import {
  ContainerBuilder,
  MediaGalleryBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SlashCommandBuilder,
  TextDisplayBuilder,
  type ChatInputCommandInteraction,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import { logger, UserError } from "@bg/core";
import type { Feature } from "../features.ts";
import { decodeId, nav, PANEL_PREFIX, submitId } from "./custom-id.ts";
import type { ActionResult, PanelContext, PanelInteraction, PanelPage } from "./types.ts";
import { buttons, divider, text, type ButtonSpec, type PanelNode } from "./view.ts";

/** 一个斜杠命令打开一个面板：从 root 页开始，之后都在这一条消息里跳转。 */
export interface PanelEntry {
  name: string;
  description: string;
  root: string;
}

export interface PanelOptions {
  entries: readonly PanelEntry[];
  pages: readonly PanelPage[];
  context(interaction: PanelInteraction): Promise<PanelContext>;
  /** 默认强调色 */
  accent: number;
}

function addNode(container: ContainerBuilder, node: PanelNode): void {
  if (node instanceof TextDisplayBuilder) container.addTextDisplayComponents(node);
  else if (node instanceof SectionBuilder) container.addSectionComponents(node);
  else if (node instanceof SeparatorBuilder) container.addSeparatorComponents(node);
  else if (node instanceof MediaGalleryBuilder) container.addMediaGalleryComponents(node);
  // discord.js 与 @discordjs/builders 的 ActionRowBuilder 泛型不互通，用 JSON 交接。
  else container.addActionRowComponents(node.toJSON());
}

export function createPanel(options: PanelOptions): Feature {
  const pages = new Map(options.pages.map((page) => [page.id, page]));
  for (const entry of options.entries) {
    if (!pages.has(entry.root)) throw new Error(`命令 /${entry.name} 的首页不存在: ${entry.root}`);
  }
  for (const page of options.pages) {
    if (page.parent && !pages.has(page.parent)) {
      throw new Error(`页面 ${page.id} 的上级 ${page.parent} 不存在`);
    }
  }

  /** 沿 parent 走到这棵页面树的根，也就是打开它的那个命令的首页。 */
  function rootOf(id: string): PanelPage | undefined {
    let page = pages.get(id);
    while (page?.parent) page = pages.get(page.parent);
    return page;
  }

  async function reachable(ctx: PanelContext, id: string): Promise<PanelPage | undefined> {
    const page = pages.get(id);
    if (!page) return undefined;
    if (page.visible && !(await page.visible(ctx))) return undefined;
    return page;
  }

  /** 渲染一页；页面不存在或无权查看时回到所属面板的首页并提示，旧面板上的失效按钮不会报错。 */
  async function compose(
    ctx: PanelContext,
    pageId: string,
    args: readonly string[],
    toast?: string,
    notice: readonly PanelNode[] = [],
  ): Promise<ContainerBuilder> {
    let page = await reachable(ctx, pageId);
    let pageArgs = [...args];
    if (!page) {
      const root = rootOf(pageId);
      page = root && (await reachable(ctx, root.id));
      if (!page) return new ContainerBuilder().addTextDisplayComponents(text("这个面板已经不可用了"));
      pageArgs = [];
      toast = "这个页面已经不可用了";
      notice = [];
    }
    const view = await page.render(ctx, pageArgs);
    const container = new ContainerBuilder().setAccentColor(view.accent ?? options.accent);
    if (toast) container.addTextDisplayComponents(text(`-# ${toast}`));
    container.addTextDisplayComponents(text(`## ${page.icon} ${page.title}`));
    if (notice.length > 0) {
      for (const node of notice) addNode(container, node);
      container.addSeparatorComponents(divider());
    }
    for (const node of view.body) addNode(container, node);

    if (page.parent) {
      const back: ButtonSpec = { id: nav(page.parent), label: "返回", emoji: "⬅️" };
      container.addSeparatorComponents(divider());
      for (const row of buttons([back])) container.addActionRowComponents(row.toJSON());
    }
    return container;
  }

  async function apply(
    interaction: MessageComponentInteraction | ModalSubmitInteraction,
    ctx: PanelContext,
    result: ActionResult,
  ): Promise<void> {
    if (result.kind === "announce" && interaction.channel?.isSendable()) {
      await interaction.channel.send(result.payload);
    }
    const container = await compose(ctx, result.page, result.args ?? [], result.toast, result.notice);
    await interaction.editReply({ components: [container] });
  }

  async function handle(interaction: MessageComponentInteraction | ModalSubmitInteraction): Promise<void> {
    const decoded = decodeId(interaction.customId);
    if (!decoded) return;
    const ctx = await options.context(interaction);
    const page = await reachable(ctx, decoded.page);

    // 弹窗必须在 3 秒内直接弹出，不能先 defer。
    if (decoded.op.kind === "modal") {
      const modal = page?.modals?.[decoded.op.name];
      if (!modal || !interaction.isMessageComponent()) return;
      const built = await modal.build(ctx, decoded.args);
      built.setCustomId(submitId(decoded.page, decoded.op.name, ...decoded.args));
      await interaction.showModal(built);
      return;
    }

    // Activity 也必须作为首个响应发出。
    if (decoded.op.kind === "launch") {
      const prepare = page?.activities?.[decoded.op.name];
      if (!prepare || !interaction.isMessageComponent()) return;
      await prepare(ctx, decoded.args);
      await interaction.launchActivity();
      return;
    }

    // 动作可能要等模型或数据库，先确认交互，再编辑原消息。
    await interaction.deferUpdate();
    if (!page || decoded.op.kind === "go") {
      await interaction.editReply({ components: [await compose(ctx, decoded.page, decoded.args)] });
      return;
    }

    try {
      let result: ActionResult | undefined;
      if (decoded.op.kind === "action") {
        const action = page.actions?.[decoded.op.name];
        const values = interaction.isAnySelectMenu() ? interaction.values : [];
        result = action ? await action.run(ctx, decoded.args, values) : undefined;
      } else if (interaction.isModalSubmit()) {
        const modal = page.modals?.[decoded.op.name];
        result = modal ? await modal.submit(ctx, decoded.args, interaction.fields) : undefined;
      }
      await apply(interaction, ctx, result ?? { kind: "render", page: page.id, args: decoded.args });
    } catch (error) {
      const toast = error instanceof UserError ? `⚠️ ${error.message}` : "⚠️ 出错了，请稍后再试";
      if (!(error instanceof UserError)) {
        logger.error({ err: error, customId: interaction.customId }, "面板操作失败");
      }
      await interaction.editReply({ components: [await compose(ctx, page.id, decoded.args, toast)] });
    }
  }

  return {
    name: "panel",
    commands: options.entries.map((entry) => ({
      data: new SlashCommandBuilder().setName(entry.name).setDescription(entry.description),
      async execute(interaction: ChatInputCommandInteraction) {
        const ctx = await options.context(interaction);
        if (!(await reachable(ctx, entry.root))) {
          await interaction.reply({ content: "你没有权限使用此命令。", flags: MessageFlags.Ephemeral });
          return;
        }
        await interaction.reply({
          components: [await compose(ctx, entry.root, [])],
          flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
        });
      },
    })),
    components: [{ customIdPrefix: PANEL_PREFIX, execute: handle }],
  };
}
