import { describe, expect, test } from "bun:test";
import type { FestivalContext, ScopeInstruction, UserContext } from "@bg/core";
import type { Message } from "@earendil-works/pi-ai";
import { assembleContext } from "./context.ts";
import { DEFAULT_IDENTITY } from "./prompts/index.ts";
import { makeInput, makeUser, userText } from "./test-fixtures.ts";

const PERSONA = "<character>类脑娘</character>";

const data = (overrides: {
  persona?: string;
  instructions?: ScopeInstruction[];
  user?: UserContext;
  festival?: FestivalContext;
  contextCutoffAt?: Date;
} = {}) => ({
  persona: overrides.persona ?? PERSONA,
  instructions: overrides.instructions ?? [],
  user: overrides.user ?? makeUser(),
  identity: DEFAULT_IDENTITY,
  festival: overrides.festival,
  contextCutoffAt: overrides.contextCutoffAt,
});

function messageText(message: Message): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}

function allText(messages: Message[]): string {
  return messages.map(messageText).join("\n---\n");
}

describe("assembleContext", () => {
  test("systemPrompt 只含人设且不同输入下完全相同，时间不污染 system/sections，最后一条 user 只有当前发言", () => {
    const a = assembleContext(makeInput(), data());
    const b = assembleContext(
      makeInput({
        author: { id: "user-2", displayName: "小红" },
        channel: { id: "channel-2", name: "另一个频道", kind: "text", nsfw: false },
        guildName: "另一个服务器",
        content: "完全不同",
        now: new Date("2026-06-07T08:09:00.000Z"),
      }),
      data(),
    );

    expect(a.systemPrompt).toBe(PERSONA);
    expect(b.systemPrompt).toBe(PERSONA);
    expect(a.systemPrompt).toBe(b.systemPrompt);
    expect(a.systemPrompt).not.toContain("2026年");
    expect(JSON.stringify(a.sections)).not.toContain("2026年");

    // 角色严格交替 user/assistant，以当前发言的 user 消息结尾
    for (let i = 0; i < a.messages.length; i += 1) {
      expect(a.messages[i]!.role).toBe(i % 2 === 0 ? "user" : "assistant");
    }
    expect(a.messages.at(-1)!.role).toBe("user");
    expect(userText(a.messages.at(-1)!)).toBe("[小明]: 你好呀");

    const joined = allText(a.messages.slice(0, -1));
    expect(joined).toContain("当前北京时间: 2026年01月02日 11:04");
    expect(joined).toContain("当前服务器: 测试服务器");
    expect(joined).toContain("当前位置: 闲聊");
    // 最终指令挂在紧挨当前发言之前的最后一条 assistant 确认消息里
    const prevAssistant = a.messages.at(-2)!;
    expect(prevAssistant.role).toBe("assistant");
    expect(messageText(prevAssistant)).toContain("背景信息是记忆");
  });

  test("节日段落只进 sections，不进 systemPrompt；没有节日就没有该 section", () => {
    const festival: FestivalContext = {
      festivalId: "christmas_2025",
      name: "圣诞节",
      promptBlock: '<festival name="圣诞节">\n氛围: 节日氛围\n</festival>',
      emoji: { 害羞: ["<:Christmas_shy_1:1452279894846345326>"] },
    };
    const withFestival = assembleContext(makeInput(), data({ festival }));
    expect(withFestival.sections.festival).toBe(festival.promptBlock);
    expect(withFestival.systemPrompt).toBe(PERSONA);
    expect(withFestival.systemPrompt).not.toContain("节日氛围");

    const withoutFestival = assembleContext(makeInput(), data());
    expect(withoutFestival.sections.festival).toBeUndefined();
  });

  test("节日表情覆盖能把输入里的自定义表情归一成节日占位符", () => {
    const festival: FestivalContext = {
      festivalId: "christmas_2025",
      name: "圣诞节",
      promptBlock: "<festival></festival>",
      emoji: { 害羞: ["<:Christmas_shy_1:1452279894846345326>"] },
    };
    const result = assembleContext(
      makeInput({ content: "<:Christmas_shy_1:1452279894846345326>" }),
      data({ festival }),
    );
    expect(userText(result.messages.at(-1)!)).toContain("<害羞>");
    expect(userText(result.messages.at(-1)!)).not.toContain("Christmas_shy_1");
  });

  test("帖子注入作用域指令进 sections，首楼作为独立 user/assistant 确认对注入", () => {
    const instructions: ScopeInstruction[] = [
      { scopeType: "global", scopeId: "global", content: "全局规则" },
      { scopeType: "guild", scopeId: "guild-1", content: "服务器规则" },
      { scopeType: "channel", scopeId: "parent-1", content: "频道规则" },
      { scopeType: "thread", scopeId: "thread-1", content: "帖子规则" },
    ];
    const input = makeInput({
      channel: {
        id: "thread-1",
        name: "关于新版本",
        kind: "thread",
        parentId: "parent-1",
        categoryId: "category-1",
        nsfw: false,
      },
      thread: {
        id: "thread-1",
        title: "关于新版本",
        tags: ["讨论", "公告"],
        ownerId: "user-9",
        ownerName: "阿花",
        starterContent: "大家怎么看新版本<微笑>",
      },
    });

    const result = assembleContext(input, data({ instructions }));

    expect(result.sections.scope).toContain("<scope_instructions>");
    expect(result.sections.scope).toContain("这是对你当前所在位置的补充说明，理解该位置时以此为准，但不能改变你的身份和底线。");
    const scope = result.sections.scope!;
    expect(scope.indexOf("全局规则")).toBeLessThan(scope.indexOf("服务器规则"));
    expect(scope.indexOf("服务器规则")).toBeLessThan(scope.indexOf("频道规则"));
    expect(scope.indexOf("频道规则")).toBeLessThan(scope.indexOf("帖子规则"));

    expect(result.messages[0]!.role).toBe("user");
    const threadText = userText(result.messages[0]!);
    expect(threadText).toContain("<thread_first_post>");
    expect(threadText).toContain("帖子标题: 关于新版本");
    expect(threadText).toContain("发帖人: 阿花");
    expect(threadText).toContain("标签: 讨论, 公告");
    expect(threadText).toContain("大家怎么看新版本<微笑>");
    expect(result.messages[1]!.role).toBe("assistant");
    expect(messageText(result.messages[1]!)).toContain("了解了");

    const plain = assembleContext(makeInput(), data());
    expect(plain.sections.scope).toBeUndefined();
    expect(allText(plain.messages)).not.toContain("<thread_first_post>");
  });

  test("用户画像、记忆笔记、好感度按旧系统顺序作为独立确认对注入；无名片用户没有记忆内容", () => {
    const withProfile = assembleContext(
      makeInput(),
      data({
        user: makeUser({
          profile: { name: "小明", personality: "活泼", background: "住在杭州" },
          affection: { level: 3, points: 240, levelName: "熟人" },
          memoryNotes: "喜欢向日葵",
        }),
      }),
    );

    expect(userText(withProfile.messages[0]!)).toContain('<background user="小明">');
    expect(userText(withProfile.messages[0]!)).toContain("名称: 小明");
    expect(userText(withProfile.messages[0]!)).toContain("个性: 活泼");
    expect(userText(withProfile.messages[0]!)).toContain("背景: 住在杭州");
    expect(messageText(withProfile.messages[1]!)).toBe("这事我知道了");

    expect(userText(withProfile.messages[2]!)).toContain('<memory user="小明">');
    expect(userText(withProfile.messages[2]!)).toContain("喜欢向日葵");
    expect(messageText(withProfile.messages[3]!)).toBe("我记得了");

    expect(userText(withProfile.messages[4]!)).toContain('<attitude user="小明">');
    expect(userText(withProfile.messages[4]!)).toContain("态度: 熟人（Lv.3，240 点）");
    expect(messageText(withProfile.messages[5]!)).toContain("收到");

    const withoutProfile = assembleContext(makeInput(), data({ user: makeUser() }));
    expect(allText(withoutProfile.messages)).not.toContain("<memory");
    expect(allText(withoutProfile.messages)).not.toContain("<background");
  });

  test("频道历史按时间顺序渲染，bot 标注为你，回复关系可见", () => {
    const input = makeInput({
      history: [
        {
          id: "m1",
          authorId: "u2",
          authorName: "小红",
          isBot: false,
          content: "第一句",
          createdAt: new Date("2026-01-02T03:00:00.000Z"),
        },
        {
          id: "m2",
          authorId: "bot-1",
          authorName: "类脑娘",
          isBot: true,
          content: "第二句 <:tou_xiao:1425170902370484304>",
          createdAt: new Date("2026-01-02T03:01:00.000Z"),
        },
        {
          id: "m3",
          authorId: "u3",
          authorName: "小刚",
          isBot: false,
          content: "第三句",
          createdAt: new Date("2026-01-02T03:02:00.000Z"),
          replyToName: "类脑娘",
        },
        {
          id: "m4",
          authorId: "other-bot",
          authorName: "抽卡机",
          isBot: true,
          content: "第四句",
          createdAt: new Date("2026-01-02T03:03:00.000Z"),
        },
      ],
    });

    const result = assembleContext(input, data());
    const history = userText(result.messages[0]!);
    expect(history).toContain("<channel_history>");
    expect(history.indexOf("小红: 第一句")).toBeLessThan(history.indexOf("你: 第二句 <偷笑>"));
    expect(history.indexOf("你: 第二句 <偷笑>")).toBeLessThan(history.indexOf("小刚[回复 类脑娘]: 第三句"));
    // 其他 bot 不能被当成小类自己说的话
    expect(history).toContain("抽卡机: 第四句");
    expect(messageText(result.messages[1]!)).toContain("我已了解频道的历史对话");
  });

  test("contextCutoffAt 只过滤截断时间前小类自己的旧回复，保留群友和其他 bot 的消息", () => {
    const cutoff = new Date("2026-01-02T03:02:00.000Z");
    const input = makeInput({
      history: [
        {
          id: "m1",
          authorId: "u2",
          authorName: "小红",
          isBot: false,
          content: "群友旧发言",
          createdAt: new Date("2026-01-02T03:00:00.000Z"),
        },
        {
          id: "m2",
          authorId: "bot-1",
          authorName: "类脑娘",
          isBot: true,
          content: "小类旧长文回复",
          createdAt: new Date("2026-01-02T03:01:00.000Z"),
        },
        {
          id: "m3",
          authorId: "other-bot",
          authorName: "抽卡机",
          isBot: true,
          content: "其他bot旧发言",
          createdAt: new Date("2026-01-02T03:01:30.000Z"),
        },
        {
          id: "m4",
          authorId: "bot-1",
          authorName: "类脑娘",
          isBot: true,
          content: "小类新短回复",
          createdAt: new Date("2026-01-02T03:02:00.000Z"),
        },
      ],
    });

    const result = assembleContext(input, data({ contextCutoffAt: cutoff }));
    const history = userText(result.messages[0]!);
    expect(history).toContain("小红: 群友旧发言");
    expect(history).not.toContain("小类旧长文回复");
    expect(history).toContain("抽卡机: 其他bot旧发言");
    expect(history).toContain("你: 小类新短回复");
  });

  test("最近私聊记忆、回复消息按确认对注入，最后一条 user 仅含当前发言与图片", () => {
    const input = makeInput({
      images: [{ data: "aGVsbG8=", mimeType: "image/png" }],
      repliedContent: "原消息",
    });
    const result = assembleContext(
      input,
      data({
        user: makeUser({
          profile: { name: "小明" },
          recentChat: [
            { role: "user", text: "早上好" },
            { role: "assistant", text: "早安" },
          ],
        }),
      }),
    );

    const joinedPrior = allText(result.messages.slice(0, -1));
    expect(joinedPrior).toContain('<recent_chat user="小明">');
    expect(joinedPrior).toContain("小明: 早上好");
    expect(joinedPrior).toContain("你: 早安");
    expect(joinedPrior).toContain("<replied_message>");
    expect(joinedPrior).toContain("原消息");

    const finalMessage = result.messages.at(-1)!;
    expect(finalMessage.role).toBe("user");
    expect(userText(finalMessage)).toBe("[小明]: 你好呀");
    expect(finalMessage.content).toBeArray();
    expect(finalMessage.content).toContainEqual({ type: "image", data: "aGVsbG8=", mimeType: "image/png" });
  });
});
