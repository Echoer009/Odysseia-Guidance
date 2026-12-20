import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MediaGalleryBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from "discord.js";

/** 容器里能放的组件。页面只用下面的工厂函数拼，避免各页各写一套 builder 细节。 */
export type PanelNode =
  | TextDisplayBuilder
  | SectionBuilder
  | SeparatorBuilder
  | MediaGalleryBuilder
  | ActionRowBuilder<ButtonBuilder>
  | ActionRowBuilder<StringSelectMenuBuilder>;

export interface ButtonSpec {
  id: string;
  label: string;
  emoji?: string;
  style?: "primary" | "secondary" | "success" | "danger";
  disabled?: boolean;
}

export interface LinkSpec {
  url: string;
  label: string;
  emoji?: string;
}

const STYLES = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
} as const;

function button(spec: ButtonSpec | LinkSpec): ButtonBuilder {
  const builder = new ButtonBuilder().setLabel(spec.label);
  if (spec.emoji) builder.setEmoji(spec.emoji);
  if ("url" in spec) return builder.setStyle(ButtonStyle.Link).setURL(spec.url);
  return builder
    .setCustomId(spec.id)
    .setStyle(STYLES[spec.style ?? "secondary"])
    .setDisabled(spec.disabled ?? false);
}

export function text(markdown: string): TextDisplayBuilder {
  return new TextDisplayBuilder().setContent(markdown);
}

export function divider(spacing: "small" | "large" = "small"): SeparatorBuilder {
  return new SeparatorBuilder().setSpacing(
    spacing === "large" ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small,
  );
}

/** 一行最多 5 个按钮；超出的自动换行。 */
export function buttons(specs: readonly (ButtonSpec | LinkSpec)[]): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < specs.length; i += 5) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(specs.slice(i, i + 5).map(button)));
  }
  return rows;
}

/** 左文右按钮：列表项“名称 + 操作”的标准写法。 */
export function row(markdown: string, accessory: ButtonSpec | LinkSpec): SectionBuilder {
  return new SectionBuilder()
    .addTextDisplayComponents(text(markdown))
    .setButtonAccessory(button(accessory));
}

/** 左文右缩略图。 */
export function card(markdown: string, thumbnailUrl: string): SectionBuilder {
  return new SectionBuilder()
    .addTextDisplayComponents(text(markdown))
    .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnailUrl));
}

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  emoji?: string;
  default?: boolean;
}

export function select(
  id: string,
  placeholder: string,
  options: readonly SelectOption[],
  range: { min?: number; max?: number } = {},
): ActionRowBuilder<StringSelectMenuBuilder> {
  // discord.js 不校验，空下拉会在 Discord 那边整条消息被拒；页面应先处理空列表。
  if (options.length === 0) throw new Error(`下拉没有选项: ${id}`);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(id)
    .setPlaceholder(placeholder)
    .setMinValues(range.min ?? 1)
    .setMaxValues(Math.min(range.max ?? 1, options.length))
    .addOptions(
      options.slice(0, 25).map((option) => ({
        value: option.value,
        label: option.label.slice(0, 100),
        description: option.description?.slice(0, 100),
        emoji: option.emoji,
        default: option.default,
      })),
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

export function gallery(urls: readonly string[]): MediaGalleryBuilder {
  return new MediaGalleryBuilder().addItems(urls.slice(0, 10).map((url) => ({ media: { url } })));
}
