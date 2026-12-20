import type { Message, UserMessage } from "@earendil-works/pi-ai";
import type { ReplyInput, UserContext } from "@bg/core";

export function makeInput(overrides: Partial<ReplyInput> = {}): ReplyInput {
  return {
    guildId: "guild-1",
    guildName: "测试服务器",
    channel: { id: "channel-1", name: "闲聊", kind: "text", nsfw: false },
    author: { id: "user-1", displayName: "小明" },
    content: "你好呀",
    images: [],
    history: [],
    botUserId: "bot-1",
    now: new Date("2026-01-02T03:04:00.000Z"),
    ...overrides,
  };
}

export function makeUser(overrides: Partial<UserContext> = {}): UserContext {
  return { personaStyle: "default", recentChat: [], ...overrides };
}

export function userText(message: Message): string {
  if (message.role !== "user") throw new Error(`not a user message: ${message.role}`);
  return textOf(message);
}

export function textOf(message: UserMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}
