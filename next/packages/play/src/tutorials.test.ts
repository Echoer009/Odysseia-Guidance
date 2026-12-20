import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { UserError, type ReplyInput } from "@bg/core";
import type { Db } from "@bg/db";
import {
  chunks,
  closeTestDb,
  createTestDb,
  documents,
  tutorialThreadSettings,
} from "@bg/db";
import { createIlikeLexical, searchTutorial } from "@bg/tools/search";
import { fixedEmbedder, makePlay, NOW } from "./test-helpers.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

function threadInput(threadId: string): ReplyInput {
  return {
    guildId: "g1",
    guildName: "测试服",
    channel: {
      id: threadId,
      name: "帖子",
      kind: "thread",
      parentId: "p1",
      categoryId: "cat1",
      nsfw: false,
    },
    author: { id: "reader", displayName: "读者" },
    content: "角色卡怎么用",
    images: [],
    history: [],
    botUserId: "bot",
    now: NOW,
  };
}

describe("tutorials", () => {
  test("添加后能列出、读取并写入带标题的向量块", async () => {
    const play = makePlay(db);
    const id = await play.tutorials.add({
      authorId: "u1",
      threadId: "t1",
      title: "角色卡教程",
      content: "先把角色卡导入酒馆",
      now: NOW,
    });

    expect(await play.tutorials.list("u1")).toEqual([
      { id, title: "角色卡教程", threadId: "t1", createdAt: NOW },
    ]);
    expect(await play.tutorials.get("u1", id)).toEqual({
      id,
      title: "角色卡教程",
      content: "先把角色卡导入酒馆",
    });
    expect(await play.tutorials.get("u2", id)).toBeUndefined();
    expect(await play.tutorials.list("u2")).toEqual([]);

    const storedChunks = await db.select().from(chunks);
    expect(storedChunks).toHaveLength(1);
    expect(storedChunks[0]?.text).toBe("角色卡教程\n先把角色卡导入酒馆");
    expect(storedChunks[0]?.chunkIndex).toBe(0);
  });

  test("只能改删自己的教程；修改会重建向量", async () => {
    const play = makePlay(db);
    const id = await play.tutorials.add({
      authorId: "u1",
      threadId: "t1",
      title: "旧标题",
      content: "旧内容",
      now: NOW,
    });

    await expect(
      play.tutorials.update("u2", id, "抢改", "抢改内容", NOW),
    ).rejects.toThrow(UserError);
    await expect(play.tutorials.remove("u2", id)).rejects.toThrow(UserError);
    expect((await play.tutorials.get("u1", id))?.title).toBe("旧标题");

    await play.tutorials.update("u1", id, "新标题", "新内容", NOW);
    expect(await play.tutorials.get("u1", id)).toEqual({
      id,
      title: "新标题",
      content: "新内容",
    });
    const storedChunks = await db.select().from(chunks);
    expect(storedChunks).toHaveLength(1);
    expect(storedChunks[0]?.text).toBe("新标题\n新内容");

    await play.tutorials.remove("u1", id);
    expect(await play.tutorials.get("u1", id)).toBeUndefined();
    expect(await db.select().from(chunks)).toHaveLength(0);
    expect(await db.select().from(documents)).toHaveLength(0);
  });

  test("默认隔离模式，切换后优先检索全部教程，再切回隔离", async () => {
    const play = makePlay(db);
    expect(await play.tutorials.searchMode("t1")).toBe("ISOLATED");

    expect(await play.tutorials.toggleSearchMode("t1")).toBe("PRIORITY");
    expect(await play.tutorials.searchMode("t1")).toBe("PRIORITY");
    const [row] = await db.select().from(tutorialThreadSettings);
    expect(row?.searchMode).toBe("PRIORITY");

    expect(await play.tutorials.toggleSearchMode("t1")).toBe("ISOLATED");
    expect(await play.tutorials.searchMode("t1")).toBe("ISOLATED");
  });

  test("新增教程能被 tools.searchTutorial 检索到，并遵守帖子搜索模式", async () => {
    const play = makePlay(db);
    await play.tutorials.add({
      authorId: "u1",
      threadId: "t1",
      title: "角色卡教程",
      content: "如何安装角色卡并放入酒馆",
      now: NOW,
    });
    await play.tutorials.add({
      authorId: "u2",
      threadId: "t2",
      title: "酒馆美化教程",
      content: "怎么替换酒馆界面的背景",
      now: NOW,
    });

    const deps = {
      db,
      embedder: fixedEmbedder(),
      lexical: createIlikeLexical(db),
    };
    const isolated = await searchTutorial(
      deps,
      threadInput("t1"),
      "角色卡",
    );
    expect(isolated.text).toContain("角色卡教程");
    expect(isolated.text).not.toContain("酒馆美化教程");

    await play.tutorials.toggleSearchMode("t1");
    const priority = await searchTutorial(
      deps,
      threadInput("t1"),
      "角色卡",
    );
    expect(priority.text).toContain("角色卡教程");
    expect(priority.text).toContain("酒馆美化教程");

    await play.tutorials.toggleSearchMode("t1");
    const back = await searchTutorial(deps, threadInput("t1"), "角色卡");
    expect(back.text).not.toContain("酒馆美化教程");
  });
});
