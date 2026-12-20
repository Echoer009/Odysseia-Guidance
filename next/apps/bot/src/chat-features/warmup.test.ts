import { describe, expect, test } from "bun:test";
import type {
  AnyThreadChannel,
  Client,
  MessageComponentInteraction,
} from "discord.js";
import type { TextGenerator, UserContext, UserContextRepo } from "@bg/core";
import type { ThreadWarmupSettings, WarmupMessages, WarmupRepo } from "@bg/db";
import { createWarmup, WARMUP_MESSAGES, type WarmupDeps } from "./warmup.ts";

interface SentDm {
  content?: string;
  components?: {
    toJSON(): { components: { custom_id: string; label: string }[] };
  }[];
}

interface FakeThread {
  id: string;
  name: string;
  ownerId: string;
  parentId: string;
  appliedTags: string[];
  guild: {
    id: string;
    name: string;
    members: { fetch(): Promise<{ displayName: string }> };
  };
  parent: { name: string; availableTags: { id: string; name: string }[] };
  messages: { fetch(): Promise<{ content: string; attachments: { size: number } }> };
  send(text: string): Promise<void>;
}

function makeRepo(overrides: Partial<WarmupRepo> = {}): WarmupRepo & {
  settings: ThreadWarmupSettings;
  saved: { userId: string; enabled: boolean }[];
} {
  const state = {
    settings: { warmupEnabled: null, blocksThreadReplies: false } as ThreadWarmupSettings,
  };
  const saved: { userId: string; enabled: boolean }[] = [];
  const repo = {
    async isWarmupEnabled() {
      return true;
    },
    async isWarmupChannel() {
      return true;
    },
    async getThreadSettings() {
      return state.settings;
    },
    async setWarmupEnabled(userId: string, enabled: boolean) {
      saved.push({ userId, enabled });
      state.settings = { ...state.settings, warmupEnabled: enabled };
    },
    async getMessagesOverride() {
      return undefined;
    },
    ...overrides,
  };
  return Object.assign(repo, { settings: state.settings, saved }) as WarmupRepo & {
    settings: ThreadWarmupSettings;
    saved: { userId: string; enabled: boolean }[];
  };
}

function makeThread(content = "首楼内容") {
  const sent: string[] = [];
  const thread: FakeThread = {
    id: "thread-1",
    name: "帖子标题",
    ownerId: "owner-1",
    parentId: "forum-1",
    appliedTags: ["tag-1"],
    guild: {
      id: "g1",
      name: "测试服",
      members: {
        async fetch() {
          return { displayName: "小明" };
        },
      },
    },
    parent: {
      name: "讨论版",
      availableTags: [{ id: "tag-1", name: "讨论" }],
    },
    messages: {
      async fetch() {
        return { content, attachments: { size: 0 } };
      },
    },
    async send(text: string) {
      sent.push(text);
    },
  };
  return { thread, sent };
}

function asThread(thread: FakeThread): AnyThreadChannel {
  return thread as unknown as AnyThreadChannel;
}

function makeClient() {
  const dms: SentDm[] = [];
  const client = {
    user: { id: "bot-1" },
    users: {
      async fetch() {
        return {
          async send(payload: SentDm) {
            dms.push(payload);
            return { id: `dm-${dms.length}` };
          },
        };
      },
    },
  };
  return { client: client as unknown as Client, dms };
}

function makeDeps(overrides: Partial<WarmupDeps> = {}) {
  const requests: Parameters<TextGenerator["generate"]>[0][] = [];
  const users: UserContextRepo = {
    async load(): Promise<UserContext> {
      return {
        personaStyle: "default",
        profile: { name: "小明", personality: "开朗" },
        memoryNotes: "喜欢角色卡",
        recentChat: [{ role: "user", text: "晚上好" }],
      };
    },
  };
  const generator: TextGenerator = {
    async generate(request) {
      requests.push(request);
      return "帖子真棒<微笑>";
    },
  };
  const { client, dms } = makeClient();
  const deps: WarmupDeps = {
    repo: makeRepo(),
    generator,
    persona: async () => ({ prompt: "基础人设" }),
    searchWorldBook: async () => "世界书背景",
    users,
    client,
    delayMs: 0,
    botName: "类脑娘",
    ...overrides,
  };
  return { deps, requests, dms };
}

describe("warmup onThreadCreate", () => {
  test("跳过 guild 暖贴开关关闭", async () => {
    const { deps, requests } = makeDeps({
      repo: makeRepo({ isWarmupEnabled: async () => false }),
    });
    const { thread, sent } = makeThread();

    await createWarmup(deps).onThreadCreate(asThread(thread));

    expect(sent).toEqual([]);
    expect(requests).toEqual([]);
  });

  test("跳过非暖贴频道", async () => {
    const { deps, requests } = makeDeps({
      repo: makeRepo({ isWarmupChannel: async () => false }),
    });
    const { thread, sent } = makeThread();

    await createWarmup(deps).onThreadCreate(asThread(thread));

    expect(sent).toEqual([]);
    expect(requests).toEqual([]);
  });

  test("跳过机器人自己发的帖子", async () => {
    const { deps, requests } = makeDeps();
    const { thread, sent } = makeThread();
    thread.ownerId = "bot-1";

    await createWarmup(deps).onThreadCreate(asThread(thread));

    expect(sent).toEqual([]);
    expect(requests).toEqual([]);
  });

  test("帖主拒绝暖贴或挂了告示牌时跳过", async () => {
    for (const settings of [
      { warmupEnabled: false, blocksThreadReplies: false },
      { warmupEnabled: null, blocksThreadReplies: true },
    ]) {
      const { deps, requests } = makeDeps({
        repo: makeRepo({ getThreadSettings: async () => settings }),
      });
      const { thread, sent } = makeThread();

      await createWarmup(deps).onThreadCreate(asThread(thread));

      expect(sent).toEqual([]);
      expect(requests).toEqual([]);
    }
  });

  test("按旧 prompt 结构生成并发送，首楼标题与截断内容都在最后的用户消息里", async () => {
    const { deps, requests } = makeDeps();
    const longContent = "a".repeat(1600);
    const { thread, sent } = makeThread(longContent);

    await createWarmup(deps).onThreadCreate(asThread(thread));

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("<:xianhua:");

    const request = requests[0]!;
    expect(request.system).toContain("基础人设");
    expect(request.system).toContain("<system_info>");
    expect(request.messages[0]!.text).toContain("用户的公开档案");
    expect(request.messages[0]!.text).toContain("喜欢角色卡");
    expect(request.messages.some((message) => message.text === "世界书背景")).toBe(true);
    expect(
      request.messages.some((message) =>
        message.text.includes(WARMUP_MESSAGES.consent_prompts[0]!.slice(0, 20)),
      ),
    ).toBe(true);

    const post = request.messages.at(-1)!.text;
    expect(post).toContain("标题: 帖子标题");
    expect(post).toContain("标签: 讨论");
    expect(post).toContain(`内容: ${"a".repeat(1500)}...`);
  });

  test("无文字但有附件时使用旧占位文案", async () => {
    const { deps, requests } = makeDeps();
    const { thread } = makeThread("");
    thread.messages = {
      async fetch() {
        return { content: "", attachments: { size: 2 } };
      },
    };

    await createWarmup(deps).onThreadCreate(asThread(thread));

    expect(requests[0]!.messages.at(-1)!.text).toContain(
      "[用户上传了 2 个附件（图片/文件）]",
    );
  });

  test("只在从未做过选择时私信征求意见，按钮写入 allow/deny", async () => {
    const repo = makeRepo();
    const { deps, dms } = makeDeps({ repo });
    const { thread } = makeThread();

    await createWarmup(deps).onThreadCreate(asThread(thread));

    expect(dms).toHaveLength(1);
    expect(dms[0]!.content).toContain("<@owner-1>");
    const buttons = dms[0]!.components![0]!.toJSON().components;
    expect(buttons.map((button) => button.custom_id)).toEqual([
      "warmup:accept:owner-1",
      "warmup:decline:owner-1",
    ]);
  });

  test("已选择过的用户不再收到私信", async () => {
    const repo = makeRepo({
      getThreadSettings: async () => ({
        warmupEnabled: true,
        blocksThreadReplies: false,
      }),
    });
    const { deps, dms } = makeDeps({ repo });

    await createWarmup(deps).onThreadCreate(asThread(makeThread().thread));

    expect(dms).toEqual([]);
  });

  test("同意/拒绝按钮通过 ComponentHandler 写库并改消息", async () => {
    const repo = makeRepo();
    const warmup = createWarmup(makeDeps({ repo }).deps);
    const updates: { content?: string; components?: unknown[] }[] = [];
    const interaction = {
      isButton: () => true,
      customId: "warmup:decline:owner-1",
      async update(payload: { content?: string; components?: unknown[] }) {
        updates.push(payload);
      },
    } as unknown as MessageComponentInteraction;

    await warmup.component.execute(interaction);

    expect(repo.saved).toEqual([{ userId: "owner-1", enabled: false }]);
    expect(updates).toHaveLength(1);
    expect(updates[0]!.content).toContain("以后我就不来打扰你的帖子啦");
    expect(updates[0]!.components).toEqual([]);
  });
});
