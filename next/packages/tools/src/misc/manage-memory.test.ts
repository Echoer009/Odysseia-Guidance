import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import {
  closeTestDb,
  createTestDb,
  documents,
  memoryNotes,
  type Db,
} from "@bg/db";
import { createManageMemoryTool, MANAGE_MEMORY_TOOL_NAME } from "./manage-memory.ts";
import { makeInput } from "./test-helpers.ts";

let db: Db;

afterEach(async () => {
  if (db) await closeTestDb(db);
});

async function seedMember(userId: string): Promise<void> {
  await db.insert(documents).values({
    kind: "member",
    externalId: `member-${userId}`,
    authorId: userId,
    content: "名片",
    metadata: {},
  });
}

describe("manage_memory", () => {
  it("add / update / delete 只作用于当前用户自己的记忆", async () => {
    db = await createTestDb();
    await seedMember("user-1");
    await seedMember("other");
    const tool = createManageMemoryTool({ db })(
      makeInput({ author: { id: "user-1", displayName: "小明" } }),
    );
    expect(tool.name).toBe(MANAGE_MEMORY_TOOL_NAME);

    const added = await tool.execute("call-1", {
      action: "add",
      category: "preference",
      content: "喜欢被叫小可爱",
    });
    const details: { note_id: number } = added.details;
    const noteId = details.note_id;
    expect(noteId).toBeGreaterThan(0);

    const [inserted] = await db
      .select()
      .from(memoryNotes)
      .where(eq(memoryNotes.id, noteId));
    expect(inserted?.userId).toBe("user-1");
    expect(inserted?.content).toBe("喜欢被叫小可爱");

    await tool.execute("call-2", {
      action: "update",
      note_id: noteId,
      content: "喜欢被叫小笨蛋",
    });
    const [updated] = await db
      .select({ content: memoryNotes.content })
      .from(memoryNotes)
      .where(eq(memoryNotes.id, noteId));
    expect(updated?.content).toBe("喜欢被叫小笨蛋");

    await tool.execute("call-3", { action: "delete", note_id: noteId });
    expect(
      await db.select({ id: memoryNotes.id }).from(memoryNotes),
    ).toHaveLength(0);
  });

  it("不能修改或删除别人的记忆条目", async () => {
    db = await createTestDb();
    await seedMember("user-1");
    const [foreign] = await db
      .insert(memoryNotes)
      .values({
        userId: "other",
        category: "status",
        content: "别人的秘密",
      })
      .returning({ id: memoryNotes.id });
    if (!foreign) throw new Error("seed failed");

    const tool = createManageMemoryTool({ db })(
      makeInput({ author: { id: "user-1", displayName: "小明" } }),
    );

    await expect(
      tool.execute("call-4", {
        action: "update",
        note_id: foreign.id,
        content: "被篡改",
      }),
    ).rejects.toThrow(`未找到ID为 ${foreign.id} 的记忆条目`);
    await expect(
      tool.execute("call-5", { action: "delete", note_id: foreign.id }),
    ).rejects.toThrow(`未找到ID为 ${foreign.id} 的记忆条目`);

    const [row] = await db
      .select({ userId: memoryNotes.userId, content: memoryNotes.content })
      .from(memoryNotes)
      .where(eq(memoryNotes.id, foreign.id));
    expect(row).toEqual({ userId: "other", content: "别人的秘密" });
  });

  it("没有社区名片的用户不能新增记忆", async () => {
    db = await createTestDb();
    const tool = createManageMemoryTool({ db })(
      makeInput({ author: { id: "user-1", displayName: "小明" } }),
    );
    await expect(
      tool.execute("call-6", {
        action: "add",
        category: "emotion",
        content: "今天很开心",
      }),
    ).rejects.toThrow("该用户没有名片");
  });
});
