import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type {
  ActionRowBuilder,
  ButtonBuilder,
  Client,
  EmbedBuilder,
  GuildMember,
  MessageComponentInteraction,
} from "discord.js";
import {
  activityIntents,
  closeTestDb,
  createActivityIntentRepo,
  createSettingsRepo,
  createTestDb,
  globalSettings,
  type Db,
  type SettingsRepo,
} from "@bg/db";
import {
  createActivityLauncher,
  createGuidanceWelcome,
  DIARY_SPEC,
  GUIDANCE_SPEC,
} from "./launchers.ts";

let db: Db;
let settings: SettingsRepo;

beforeAll(async () => {
  db = await createTestDb();
  settings = createSettingsRepo(db);
});

beforeEach(async () => {
  await db.delete(globalSettings);
  await db.delete(activityIntents);
});

afterAll(async () => {
  await closeTestDb(db);
});

interface FakeMessage {
  id: string;
  url: string;
}

interface FakeChannelState {
  messages: Record<string, FakeMessage>;
}

interface LauncherPayload {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

/** 最小 Discord 侧假对象：频道按 id 存消息，发送时记录载荷并生成自增 id。 */
function makeChannelClient(channels: Record<string, FakeChannelState>) {
  const sent: { channelId: string; payload: LauncherPayload }[] = [];
  const client = {
    channels: {
      async fetch(channelId: string) {
        const state = channels[channelId];
        if (!state) return null;
        return {
          isTextBased: () => true,
          isSendable: () => true,
          messages: {
            async fetch(messageId: string) {
              const message = state.messages[messageId];
              if (!message) throw Object.assign(new Error("Unknown Message"), { code: 10008 });
              return message;
            },
          },
          async send(payload: LauncherPayload) {
            const id = `m${sent.length + 1}`;
            sent.push({ channelId, payload });
            return { id, url: `https://discord.com/channels/g1/${channelId}/${id}` };
          },
        };
      },
    },
  };
  return { client: client as unknown as Client, sent };
}

/** 私信发到哪里由当前用例决定 */
let dmSend: (payload: unknown) => Promise<void> = async () => {};

function member(id: string, roleIds: string[]): GuildMember {
  return {
    id,
    partial: false,
    user: { id, bot: false, send: (payload: unknown) => dmSend(payload) },
    roles: { cache: new Map(roleIds.map((roleId) => [roleId, {}])) },
  } as unknown as GuildMember;
}

function buttonInteraction(customId: string, userId: string, launched: string[]) {
  return {
    customId,
    user: { id: userId },
    isButton: () => true,
    async launchActivity() {
      launched.push(customId);
    },
  } as unknown as MessageComponentInteraction;
}

describe("常驻消息启动器", () => {
  test("频道里已有常驻消息时跳过发送并沿用跳转链接", async () => {
    await settings.setGlobal("guidance_message_id", "m0");
    const { client, sent } = makeChannelClient({
      c1: { messages: { m0: { id: "m0", url: "https://discord.com/channels/g1/c1/m0" } } },
    });
    const launcher = createActivityLauncher({
      settings,
      setIntent: createActivityIntentRepo(db).set,
      spec: GUIDANCE_SPEC("类脑娘", "c1"),
    });

    await launcher.feature.onReady!(client);

    expect(sent).toHaveLength(0);
    expect(launcher.jumpUrl()).toBe("https://discord.com/channels/g1/c1/m0");
    expect(await settings.getGlobal("guidance_message_id")).toBe("m0");
    expect(await settings.getGlobal("guidance_url")).toBeUndefined();
  });

  test("消息被删除后重发并写回 id 与跳转链接", async () => {
    await settings.setGlobal("guidance_message_id", "m0");
    const { client, sent } = makeChannelClient({ c1: { messages: {} } });
    const launcher = createActivityLauncher({
      settings,
      setIntent: createActivityIntentRepo(db).set,
      spec: GUIDANCE_SPEC("类脑娘", "c1"),
    });

    await launcher.feature.onReady!(client);

    expect(sent).toHaveLength(1);
    expect(await settings.getGlobal("guidance_message_id")).toBe("m1");
    expect(await settings.getGlobal("guidance_url")).toBe(
      "https://discord.com/channels/g1/c1/m1",
    );
    expect(launcher.jumpUrl()).toBe("https://discord.com/channels/g1/c1/m1");
  });

  test("常驻消息换到新频道后重发到配置的频道", async () => {
    await settings.setGlobal("guidance_message_id", "m0");
    const { client, sent } = makeChannelClient({
      "c-old": { messages: { m0: { id: "m0", url: "https://discord.com/channels/g1/c-old/m0" } } },
      "c-new": { messages: {} },
    });
    const launcher = createActivityLauncher({
      settings,
      setIntent: createActivityIntentRepo(db).set,
      spec: GUIDANCE_SPEC("类脑娘", "c-new"),
    });

    await launcher.feature.onReady!(client);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.channelId).toBe("c-new");
    expect(await settings.getGlobal("guidance_message_id")).toBe("m1");
  });

  test("频道为空串时不发常驻消息，但按钮处理已注册", async () => {
    const client = {
      channels: {
        async fetch() {
          throw new Error("不该读取频道");
        },
      },
    } as unknown as Client;
    const launcher = createActivityLauncher({
      settings,
      setIntent: createActivityIntentRepo(db).set,
      spec: DIARY_SPEC("类脑娘", ""),
    });

    await launcher.feature.onReady!(client);

    expect(launcher.jumpUrl()).toBeUndefined();
    expect(launcher.feature.components?.[0]?.customIdPrefix).toBe("diary:");
  });

  test("点击旧消息上的按钮写入 intent 并启动 Activity", async () => {
    const { client } = makeChannelClient({});
    const launcher = createActivityLauncher({
      settings,
      setIntent: createActivityIntentRepo(db).set,
      spec: GUIDANCE_SPEC("类脑娘", "c1"),
    });
    const launched: string[] = [];

    await launcher.feature.components![0]!.execute(
      buttonInteraction("guidance:start", "u1", launched),
    );

    const rows = await db.select().from(activityIntents);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: "u1", intent: "guidance" });
    expect(launched).toEqual(["guidance:start"]);
  });

  test("日记按钮写 diary intent 且常驻消息带 diary:start 按钮", async () => {
    const { client, sent } = makeChannelClient({ c2: { messages: {} } });
    const launcher = createActivityLauncher({
      settings,
      setIntent: createActivityIntentRepo(db).set,
      spec: DIARY_SPEC("类脑娘", "c2"),
    });

    await launcher.feature.onReady!(client);
    expect(sent[0]!.payload.components[0]!.toJSON().components[0]).toMatchObject({
      custom_id: "diary:start",
      label: "翻开日记",
    });
    expect(await settings.getGlobal("diary_message_id")).toBe("m1");
    expect(await settings.getGlobal("guidance_url")).toBeUndefined();

    const launched: string[] = [];
    await launcher.feature.components![0]!.execute(
      buttonInteraction("diary:start", "u2", launched),
    );

    const rows = await db.select().from(activityIntents);
    expect(rows[0]).toMatchObject({ userId: "u2", intent: "diary" });
    expect(launched).toEqual(["diary:start"]);
  });
});

describe("新人引导欢迎私信", () => {
  function makeWelcome(options: {
    jumpUrl?: () => string | undefined;
    triggerRoleId?: string;
    send?: (payload: unknown) => Promise<void>;
  }) {
    const scheduled: (() => Promise<void>)[] = [];
    const dms: LauncherPayload[] = [];
    dmSend =
      options.send ??
      (async (payload) => {
        dms.push(payload as LauncherPayload);
      });
    const feature = createGuidanceWelcome({
      triggerRoleId: options.triggerRoleId ?? "role-trigger",
      delayMs: 30_000,
      jumpUrl: options.jumpUrl ?? (() => undefined),
      botName: "类脑娘",
      schedule: (fn) => {
        scheduled.push(fn);
      },
    });
    return { feature, scheduled, dms };
  }

  async function runNext(scheduled: (() => Promise<void>)[]) {
    const fn = scheduled.shift();
    expect(fn).toBeDefined();
    await fn!();
  }

  test("身份组新增后排一次私信，延迟前不发送", async () => {
    const { feature, scheduled, dms } = makeWelcome({});

    await feature.onMemberUpdate!(member("u1", []), member("u1", ["role-trigger"]));

    expect(scheduled).toHaveLength(1);
    expect(dms).toHaveLength(0);

    await runNext(scheduled);
    expect(dms).toHaveLength(1);
  });

  test("重启后没缓存的成员（before 是 partial）不触发，避免重复打扰老成员", async () => {
    const { feature, scheduled } = makeWelcome({});
    await feature.onMemberUpdate!({ ...member("u1", []), partial: true } as unknown as GuildMember, member("u1", ["role-trigger"]));
    expect(scheduled).toHaveLength(0);
  });

  test("已有身份组或身份组没变化不触发", async () => {
    const { feature, scheduled } = makeWelcome({});
    await feature.onMemberUpdate!(member("u1", ["role-trigger"]), member("u1", ["role-trigger"]));
    await feature.onMemberUpdate!(member("u1", []), member("u1", []));

    expect(scheduled).toHaveLength(0);
  });

  test("triggerRoleId 为空串时完全不触发", async () => {
    const { feature, scheduled } = makeWelcome({ triggerRoleId: "" });
    await feature.onMemberUpdate!(member("u1", []), member("u1", ["role-trigger"]));

    expect(scheduled).toHaveLength(0);
  });

  test("等待中的同一用户重复触发只排一次私信", async () => {
    const { feature, scheduled, dms } = makeWelcome({});
    await feature.onMemberUpdate!(member("u1", []), member("u1", ["role-trigger"]));
    await feature.onMemberUpdate!(member("u1", []), member("u1", ["role-trigger"]));
    expect(scheduled).toHaveLength(1);

    await runNext(scheduled);
    expect(dms).toHaveLength(1);

    // 发送结束后等待集合清空，再次拿到身份组还能重新触发。
    await feature.onMemberUpdate!(member("u1", []), member("u1", ["role-trigger"]));
    expect(scheduled).toHaveLength(1);
  });

  test("没有跳转链接时改用 guidance:start Activity 按钮", async () => {
    const { feature, scheduled, dms } = makeWelcome({});

    await feature.onMemberUpdate!(member("u1", []), member("u1", ["role-trigger"]));
    await runNext(scheduled);

    expect(dms[0]!.components[0]!.toJSON().components[0]).toMatchObject({
      custom_id: "guidance:start",
      label: "开始引导",
    });
  });

  test("有跳转链接时用链接按钮", async () => {
    const jumpUrl = "https://discord.com/channels/g1/c1/m1";
    const { feature, scheduled, dms } = makeWelcome({ jumpUrl: () => jumpUrl });
    await feature.onMemberUpdate!(member("u1", []), member("u1", ["role-trigger"]));
    await runNext(scheduled);

    expect(dms[0]!.components[0]!.toJSON().components[0]).toMatchObject({
      url: jumpUrl,
      label: "前往引导频道",
    });
  });

  test("用户关闭私信时只警告不抛出，其它异常继续抛", async () => {
    const closed = makeWelcome({
      send: async () => {
        throw Object.assign(new Error("Cannot send messages to this user"), { code: 50007 });
      },
    });
    await closed.feature.onMemberUpdate!(
      member("u1", []),
      member("u1", ["role-trigger"]),
    );
    await expect(runNext(closed.scheduled)).resolves.toBeUndefined();

    const broken = makeWelcome({
      send: async () => {
        throw new Error("网络炸了");
      },
    });
    await broken.feature.onMemberUpdate!(
      member("u2", []),
      member("u2", ["role-trigger"]),
    );
    await expect(runNext(broken.scheduled)).rejects.toThrow("网络炸了");
  });
});
