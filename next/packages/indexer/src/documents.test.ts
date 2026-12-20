import { describe, expect, it } from "bun:test";
import { CHUNK_OVERLAP, CHUNK_SIZE, splitChunks } from "@bg/core";
import { buildPostDocument, chunkDocument, stripNul } from "./documents.ts";

describe("forum document chunking", () => {
  it("splits around 800 chars with 100 chars of overlap", () => {
    const chunks = splitChunks("x".repeat(1700));
    expect(chunks.map((chunk) => chunk.length)).toEqual([CHUNK_SIZE, CHUNK_SIZE, 300]);
    expect(chunks[0]!.slice(-CHUNK_OVERLAP)).toBe(chunks[1]!.slice(0, CHUNK_OVERLAP));
    expect(chunks[1]!.slice(-CHUNK_OVERLAP)).toBe(chunks[2]!.slice(0, CHUNK_OVERLAP));
  });

  it("prefixes every chunk with the thread title", () => {
    const chunks = chunkDocument("如何提问", "答".repeat(900));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.startsWith("如何提问\n")).toBe(true);
  });
});

describe("document sanitising", () => {
  it("drops NUL bytes that Postgres rejects", () => {
    expect(stripNul("正常\u0000文本")).toBe("正常文本");
    const draft = buildPostDocument(
      {
        messageId: "m1",
        guildId: "g1",
        forumId: "f1",
        threadId: "t1",
        threadTitle: "标题\u0000",
        authorId: "u1",
        authorName: "路人",
        content: "正文\u0000里有空字节",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        url: "https://discord.com/channels/g1/t1/m1",
      },
      "link",
    );
    expect(draft.content).toBe("正文里有空字节");
    expect(draft.title).toBe("标题");
  });
});
