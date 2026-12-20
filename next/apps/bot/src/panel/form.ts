import {
  ChannelSelectMenuBuilder,
  ChannelType,
  FileUploadBuilder,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { SelectOption } from "./view.ts";

/** 弹窗字段。customId 由框架在弹出时统一改写，这里只管字段 id。 */
export type FieldSpec =
  | {
      kind: "text";
      id: string;
      label: string;
      long?: boolean;
      value?: string;
      placeholder?: string;
      required?: boolean;
      max?: number;
    }
  | { kind: "file"; id: string; label: string; required?: boolean }
  | { kind: "channels"; id: string; label: string; selected?: readonly string[]; max?: number }
  | { kind: "choice"; id: string; label: string; options: readonly SelectOption[]; max?: number };

function field(spec: FieldSpec): LabelBuilder {
  const label = new LabelBuilder().setLabel(spec.label);
  switch (spec.kind) {
    case "text": {
      const input = new TextInputBuilder()
        .setCustomId(spec.id)
        .setStyle(spec.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
        .setRequired(spec.required ?? true)
        .setMaxLength(spec.max ?? (spec.long ? 4000 : 100));
      if (spec.value) input.setValue(spec.value.slice(0, spec.max ?? 4000));
      if (spec.placeholder) input.setPlaceholder(spec.placeholder);
      return label.setTextInputComponent(input);
    }
    case "file":
      return label.setFileUploadComponent(
        new FileUploadBuilder().setCustomId(spec.id).setRequired(spec.required ?? true).setMaxValues(1),
      );
    case "channels": {
      const menu = new ChannelSelectMenuBuilder()
        .setCustomId(spec.id)
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildForum, ChannelType.GuildCategory)
        .setMinValues(0)
        .setMaxValues(spec.max ?? 25)
        .setRequired(false);
      if (spec.selected?.length) menu.setDefaultChannels(...spec.selected.slice(0, spec.max ?? 25));
      return label.setChannelSelectMenuComponent(menu);
    }
    case "choice":
      return label.setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId(spec.id)
          .setMinValues(0)
          .setMaxValues(Math.min(spec.max ?? 1, spec.options.length))
          .setRequired(false)
          .addOptions(
            spec.options.slice(0, 25).map((option) => ({
              value: option.value,
              label: option.label.slice(0, 100),
              description: option.description?.slice(0, 100),
              default: option.default,
            })),
          ),
      );
  }
}

/** 一个弹窗最多 5 个字段。 */
export function form(title: string, fields: readonly FieldSpec[]): ModalBuilder {
  return new ModalBuilder()
    .setCustomId("pending")
    .setTitle(title.slice(0, 45))
    .addLabelComponents(fields.slice(0, 5).map(field));
}
