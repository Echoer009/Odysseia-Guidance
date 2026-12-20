import { expect, test } from "bun:test";
import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Client,
  type Interaction,
} from "discord.js";
import {
  createInteractionDispatcher,
  prepareFeatures,
  registerCommands,
  type Feature,
  type SlashCommand,
} from "./features.ts";


function command(name: string, onExecute: () => void): SlashCommand {
  return {
    data: new SlashCommandBuilder().setName(name).setDescription(`${name} 命令`),
    async execute() {
      onExecute();
    },
  };
}

test("斜杠命令重名在启动时抛错", () => {
  const features: Feature[] = [
    { name: "a", commands: [command("ping", () => {})] },
    { name: "b", commands: [command("ping", () => {})] },
  ];

  expect(() => prepareFeatures(features)).toThrow("斜杠命令重名");
});

test("customId 前缀完全相同或互相包含都抛错", () => {
  const exact: Feature[] = [
    { name: "a", components: [{ customIdPrefix: "shop:", execute: async () => {} }] },
    { name: "b", components: [{ customIdPrefix: "shop:", execute: async () => {} }] },
  ];
  expect(() => prepareFeatures(exact)).toThrow("customId 前缀冲突");

  const nested: Feature[] = [
    { name: "a", components: [{ customIdPrefix: "shop:", execute: async () => {} }] },
    {
      name: "b",
      components: [{ customIdPrefix: "shop:buy", execute: async () => {} }],
    },
  ];
  expect(() => prepareFeatures(nested)).toThrow("customId 前缀冲突");
});

test("不冲突的组件前缀可以共存", () => {
  const prepared = prepareFeatures([
    { name: "a", components: [{ customIdPrefix: "shop:", execute: async () => {} }] },
    { name: "b", components: [{ customIdPrefix: "game:", execute: async () => {} }] },
  ]);
  expect(prepared.components).toHaveLength(2);
});

test("交互按命令名分发", async () => {
  const called: string[] = [];
  const dispatch = createInteractionDispatcher([
    { name: "a", commands: [command("ping", () => called.push("ping"))] },
    { name: "b", commands: [command("pong", () => called.push("pong"))] },
  ]);

  await dispatch({
    isChatInputCommand: () => true,
    commandName: "pong",
  } as unknown as Interaction);

  expect(called).toEqual(["pong"]);
});

test("交互按 customId 前缀分发按钮/选择菜单/弹窗", async () => {
  const called: string[] = [];
  const dispatch = createInteractionDispatcher([
    {
      name: "shop",
      components: [
        {
          customIdPrefix: "shop:",
          execute: async (interaction) => {
            called.push(interaction.customId);
          },
        },
      ],
    },
  ]);

  await dispatch({
    isChatInputCommand: () => false,
    isMessageComponent: () => true,
    isModalSubmit: () => false,
    customId: "shop:buy:123",
  } as unknown as Interaction);
  await dispatch({
    isChatInputCommand: () => false,
    isMessageComponent: () => false,
    isModalSubmit: () => true,
    customId: "shop:modal",
  } as unknown as Interaction);
  await dispatch({
    isChatInputCommand: () => false,
    isMessageComponent: () => true,
    isModalSubmit: () => false,
    customId: "unknown:1",
  } as unknown as Interaction);

  expect(called).toEqual(["shop:buy:123", "shop:modal"]);
});

test("启动时把命令注册到 allowlist 内每个服务器的 guild.commands", async () => {
  const registered: string[][] = [];
  const guild = {
    commands: {
      async set(commands: SlashCommandBuilder[]) {
        registered.push(commands.map((item) => item.name));
      },
    },
  };
  const client = {
    guilds: {
      cache: new Map([["g1", guild]]),
      async fetch() {
        return guild;
      },
    },
  } as unknown as Client;

  await registerCommands(
    client,
    [{ name: "a", commands: [command("ping", () => {}), command("help", () => {})] }],
    ["g1"],
  );

  expect(registered).toEqual([["ping", "help"]]);
});
