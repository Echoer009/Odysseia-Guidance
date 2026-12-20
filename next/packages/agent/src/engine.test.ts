import { describe, expect, test } from "bun:test";
import type {
  FestivalContext,
  FestivalProvider,
  PromptRepo,
  ReplyInput,
  ScopeInstructionRepo,
  UserContextRepo,
} from "@bg/core";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createReplyEngine, type ReplyEngineDeps } from "./engine.ts";
import { DEFAULT_IDENTITY } from "./prompts/index.ts";
import { makeInput, makeUser } from "./test-fixtures.ts";

const PERSONA = "<character>测试人设</character>";

function setup(overrides: Partial<ReplyEngineDeps> = {}) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);

  const executed: string[] = [];
  const lookupTool: AgentTool<any> = {
    name: "lookup",
    label: "Lookup",
    description: "查资料",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      executed.push("lookup");
      return { content: [{ type: "text", text: "资料内容" }], details: {} };
    },
  };

  const prompts: PromptRepo = { getPersonaPrompt: async () => PERSONA };
  const scopes: ScopeInstructionRepo = { listFor: async () => [] };
  const users: UserContextRepo = { load: async () => makeUser() };

  const deps: ReplyEngineDeps = {
    models,
    model: faux.getModel(),
    prompts,
    scopes,
    users,
    tools: async () => [lookupTool],
    identity: DEFAULT_IDENTITY,
    ...overrides,
  };

  return { faux, deps, engine: createReplyEngine(deps), executed };
}

describe("createReplyEngine", () => {
  test("一次工具调用后返回最终文本，toolsCalled 去重保序", async () => {
    const { faux, engine, executed } = setup();
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("lookup", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("查到了<微笑>")]),
    ]);

    const result = await engine.reply(makeInput());

    expect(executed).toEqual(["lookup"]);
    expect(result.toolsCalled).toEqual(["lookup"]);
    expect(result.text).toBe("查到了<:xianhua:1410752700702003210>");
  });

  test("支持超过 6 轮的连续工具调用直到模型结束", async () => {
    const { faux, engine, executed } = setup();
    faux.setResponses([
      ...Array.from({ length: 7 }, () =>
        fauxAssistantMessage([fauxToolCall("lookup", {})], { stopReason: "toolUse" }),
      ),
      fauxAssistantMessage([fauxText("查完了")]),
    ]);

    const result = await engine.reply(makeInput());

    expect(executed).toHaveLength(7);
    expect(result.toolsCalled).toEqual(["lookup"]);
    expect(result.text).toBe("查完了");
    expect(faux.getPendingResponseCount()).toBe(0);
  });

  test("首轮输出是乱码时重试一次并采用第二轮的文本", async () => {
    const { faux, engine } = setup();
    faux.setResponses([
      fauxAssistantMessage([fauxText("着\uFFFD述CF-messageUNUSED82 pulled Dortmund BOOST @{ nameLabel81")]),
      fauxAssistantMessage([fauxText("正常回复")]),
    ]);

    const result = await engine.reply(makeInput());

    expect(result.text).toBe("正常回复");
    expect(result.retriedForGarbled).toBe(true);
    expect(faux.getPendingResponseCount()).toBe(0);
  });

  test("重试后仍是乱码时返回兜底文案", async () => {
    const { faux, engine } = setup();
    const garbage = "着\uFFFD述CF-messageUNUSED82 pulled Dortmund BOOST @{ nameLabel81";
    faux.setResponses([
      fauxAssistantMessage([fauxText(garbage)]),
      fauxAssistantMessage([fauxText(garbage)]),
    ]);

    const result = await engine.reply(makeInput());

    expect(result.text).toContain("卡了一下");
    expect(result.retriedForGarbled).toBe(true);
  });

  test("模型 error 时 reply 抛出带 errorMessage 的错误", async () => {
    const { faux, engine } = setup();
    faux.setResponses([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" }),
    ]);

    await expect(engine.reply(makeInput())).rejects.toThrow("boom");
  });

  test("节日 provider 与 persona 并行读取，段落进入 system 消息的 sections", async () => {
    const promptBlock = '<festival name="圣诞节">\n氛围: 节日氛围\n</festival>';
    const seen: Date[] = [];
    const festival: FestivalProvider = {
      current: async (now) => {
        seen.push(now);
        const context: FestivalContext = {
          festivalId: "christmas_2025",
          name: "圣诞节",
          promptBlock,
          emoji: {},
        };
        return context;
      },
    };
    const { faux, engine } = setup({ festival });
    const captured: { messages: unknown[] }[] = [];
    faux.setResponses([
      (context) => {
        captured.push(context as unknown as { messages: unknown[] });
        return fauxAssistantMessage([fauxText("好")]);
      },
    ]);

    const input = makeInput();
    await engine.reply(input);

    expect(seen).toEqual([input.now]);
    const system = captured[0]!.messages[0] as {
      role: string;
      sections?: Record<string, string>;
    };
    expect(system.role).toBe("system");
    expect(system.sections?.festival).toBe(promptBlock);
  });

  test("节日表情覆盖用于最终回复", async () => {
    const festival: FestivalProvider = {
      current: async () => ({
        festivalId: "christmas_2025",
        name: "圣诞节",
        promptBlock: "<festival></festival>",
        emoji: { 微笑: ["<:xmas_smile:999>"] },
      }),
    };
    const { faux, engine } = setup({ festival });
    faux.setResponses([fauxAssistantMessage([fauxText("开心<微笑>")])]);

    const result = await engine.reply(makeInput());

    expect(result.text).toBe("开心<:xmas_smile:999>");
  });

  test("人设按用户 personaStyle 读取，作用域参数包含频道、父频道和分类", async () => {
    const seenStyles: string[] = [];
    const seenScopes: Parameters<ScopeInstructionRepo["listFor"]>[0][] = [];
    const { faux, engine } = setup({
      prompts: {
        getPersonaPrompt: async (style, modelId) => {
          seenStyles.push(`${style}@${modelId}`);
          return PERSONA;
        },
      },
      scopes: {
        listFor: async (scopes) => {
          seenScopes.push(scopes);
          return [];
        },
      },
      users: {
        load: async () =>
          makeUser({
            personaStyle: "gentle",
            profile: { name: "小明" },
            recentChat: [],
          }),
      },
    });
    faux.setResponses([fauxAssistantMessage([fauxText("好")])]);

    const input: ReplyInput = makeInput({
      channel: {
        id: "thread-1",
        name: "帖子",
        kind: "thread",
        parentId: "parent-1",
        categoryId: "category-1",
        nsfw: false,
      },
      thread: {
        id: "thread-1",
        title: "帖子",
        tags: [],
        ownerId: "owner-1",
        ownerName: "楼主",
      },
    });

    await engine.reply(input);

    expect(seenStyles).toEqual([`gentle@${faux.getModel().id}`]);
    expect(seenScopes).toEqual([
      {
        guildId: "guild-1",
        channelIds: ["thread-1", "parent-1", "category-1"],
        threadId: "thread-1",
      },
    ]);
  });
});
