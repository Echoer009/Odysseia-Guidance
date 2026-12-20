import { afterEach, describe, expect, it } from "bun:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ReplyInput } from "@bg/core";
import { obj } from "@earendil-works/pi-schema";
import {
  closeTestDb,
  createTestDb,
  globalSettings,
  toolSettings,
  type Db,
} from "@bg/db";
import { createToolFactory, type ToolFactoryDeps } from "./registry.ts";
import { makeInput } from "./misc/test-helpers.ts";

let db: Db;

afterEach(async () => {
  if (db) await closeTestDb(db);
});

function builder(name: string): (input: ReplyInput) => AgentTool {
  return () => ({
    name,
    label: name,
    description: name,
    parameters: obj({}),
    execute: async () => ({ content: [], details: {} }),
  });
}

function deps(disabledByEnv: string[] = []): ToolFactoryDeps {
  return {
    db,
    builders: {
      search: builder("search"),
      tarot_reading: builder("tarot_reading"),
      issue_user_warning: builder("issue_user_warning"),
    },
    disabledByEnv,
  };
}

async function names(factory: ReturnType<typeof createToolFactory>) {
  return (await factory(makeInput())).map((tool) => tool.name).sort();
}

describe("createToolFactory", () => {
  it("非帖子上下文用默认工具集", async () => {
    db = await createTestDb();
    expect(await names(createToolFactory(deps()))).toEqual([
      "issue_user_warning",
      "search",
      "tarot_reading",
    ]);
  });

  it("环境变量和数据库全局禁用都会过滤工具", async () => {
    db = await createTestDb();
    await db.insert(globalSettings).values({
      key: "disabled_tools",
      value: "search,不存在的旧工具",
    });
    expect(await names(createToolFactory(deps(["tarot_reading"])))).toEqual([
      "issue_user_warning",
    ]);
  });

  it("帖子里按帖主的 enabled_tools 过滤", async () => {
    db = await createTestDb();
    await db.insert(toolSettings).values({
      userId: "owner-1",
      enabledTools: ["search"],
    });
    const input = makeInput({
      author: { id: "visitor", displayName: "访客" },
      thread: {
        id: "thread-1",
        title: "帖子",
        tags: [],
        ownerId: "owner-1",
        ownerName: "帖主",
      },
    });
    const tools = await createToolFactory(deps())(input);
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "issue_user_warning",
      "search",
    ]);
  });

  it("受保护工具不会被帖主关掉", async () => {
    db = await createTestDb();
    await db.insert(toolSettings).values({
      userId: "owner-1",
      enabledTools: ["tarot_reading"],
    });
    await db.insert(globalSettings).values({
      key: "protected_tools",
      value: "issue_user_warning",
    });
    const input = makeInput({
      thread: {
        id: "thread-1",
        title: "帖子",
        tags: [],
        ownerId: "owner-1",
        ownerName: "帖主",
      },
    });
    const toolNames = (await createToolFactory(deps())(input)).map(
      (tool) => tool.name,
    );
    expect(toolNames.sort()).toEqual(["issue_user_warning", "tarot_reading"]);
  });

  it("帖主 enabled_tools 为空时恢复默认", async () => {
    db = await createTestDb();
    await db.insert(toolSettings).values({ userId: "owner-1", enabledTools: [] });
    const input = makeInput({
      thread: {
        id: "thread-1",
        title: "帖子",
        tags: [],
        ownerId: "owner-1",
        ownerName: "帖主",
      },
    });
    const toolNames = (await createToolFactory(deps())(input)).map(
      (tool) => tool.name,
    );
    expect(toolNames.sort()).toEqual([
      "issue_user_warning",
      "search",
      "tarot_reading",
    ]);
  });
});
