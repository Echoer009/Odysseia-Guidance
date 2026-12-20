import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createTestDb, photoEntries, type Db } from "@bg/db";
import { createFetchHandler, HttpError, json } from "../http.ts";
import type { DiscordAuth, DiscordUser } from "../discord.ts";
import { createPhotoApp } from "./photo.ts";

const ZONE_MESSAGES = [
  "这里不可以放哦，会挡住画面里的大家",
  "这片是保留区域呀，换一边试试嘛",
  "这里被涂掉了啦，往旁边挪一挪～",
  "这里圈起来了呀，别处看看吧～",
];

const OVERLAP_MESSAGES = [
  "这里不可以放哦，已经有小伙伴啦",
  "这块地方刚被坐下呀，换个位置嘛",
  "慢了一步，这里有人啦～",
  "挤不下啦，旁边找找看哦",
  "这里已经有小伙伴了哦，再挑挑别处吧",
];

const BG_WIDTH = 400;
const BG_HEIGHT = 300;

interface EntryPayload {
  id: number;
  user_id: string;
  display_name: string;
  blessing: string;
  x_ratio: number;
  y_ratio: number;
  scale: number;
  avatar_url: string | null;
  created_at: string;
}

interface EntryResponse {
  success: boolean;
  entry: EntryPayload;
}

interface EntriesResponse {
  entries: EntryPayload[];
}

interface MeResponse {
  user_id: string;
  username: string | null;
  is_admin: boolean;
  entry: EntryPayload | null;
}

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(options: { avatarFails?: boolean } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "photo-wall-"));
  tempDirs.push(dataDir);
  await mkdir(join(dataDir, "avatars"), { recursive: true });
  await writeFile(
    join(dataDir, "background.jpg"),
    await sharp({
      create: { width: BG_WIDTH, height: BG_HEIGHT, channels: 3, background: "#203040" },
    })
      .jpeg()
      .toBuffer(),
  );

  const avatarPng = await sharp({
    create: { width: 64, height: 64, channels: 4, background: { r: 210, g: 120, b: 70, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const users: Record<string, DiscordUser> = {
    user: { id: "111", username: "小明", globalName: null, avatar: "hash" },
    admin: { id: "222", username: "管理员", globalName: "管理喵", avatar: null },
  };

  const auth: DiscordAuth = {
    tokenRoute: {
      method: "POST",
      path: "/api/token",
      handler: () => json({ access_token: "token" }),
    },
    async user(req) {
      const header = req.headers.get("authorization") ?? "";
      const token = header.startsWith("Bearer ") ? header.slice(7) : "";
      const found = users[token];
      if (!found) throw new HttpError(401, "Missing authentication token");
      return found;
    },
    async nickname() {
      return null;
    },
  };

  // Bun 的 typeof fetch 带 preconnect；测试只把它当请求函数用。
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://cdn.discordapp.com/")) throw new Error(`unexpected URL: ${url}`);
    if (options.avatarFails) return new Response("down", { status: 500 });
    return new Response(avatarPng, { headers: { "Content-Type": "image/png" } });
  }) as typeof fetch;

  const db: Db = await createTestDb();
  const app = createPhotoApp({
    db,
    auth,
    dataDir,
    adminIds: ["222"],
    fetch: fakeFetch,
    random: () => 0,
  });
  const handler = createFetchHandler(app, join(dataDir, "dist"));

  function call(
    path: string,
    options: { method?: string; token?: string; body?: unknown } = {},
  ): Promise<Response> {
    const headers = new Headers();
    if (options.token) headers.set("authorization", `Bearer ${options.token}`);
    let body: string | undefined;
    if (options.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.body);
    }
    return handler(
      new Request(`http://localhost${path}`, {
        method: options.method ?? (options.body === undefined ? "GET" : "POST"),
        headers,
        body,
      }),
    );
  }

  return { dataDir, db, call };
}

describe("照片墙留影", () => {
  test("祝福长度校验，成功后公开列表与自己都能看到，再次提交是覆盖", async () => {
    const { call, dataDir, db } = await setup();

    const unauth = await call("/api/photo/entries", {
      body: { blessing: "你好", x_ratio: 0.2, y_ratio: 0.3 },
    });
    expect(unauth.status).toBe(401);

    const empty = await call("/api/photo/entries", {
      token: "user",
      body: { blessing: "   ", x_ratio: 0.2, y_ratio: 0.3 },
    });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ detail: "祝福长度需在 1-100 字之间" });

    const tooLong = await call("/api/photo/entries", {
      token: "user",
      body: { blessing: "祝".repeat(101), x_ratio: 0.2, y_ratio: 0.3 },
    });
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toEqual({ detail: "祝福长度需在 1-100 字之间" });

    const created = await call("/api/photo/entries", {
      token: "user",
      body: { blessing: " 中秋快乐 ", x_ratio: 0.2, y_ratio: 0.3 },
    });
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as EntryResponse;
    expect(createdBody.success).toBe(true);
    expect(createdBody.entry).toMatchObject({
      user_id: "111",
      display_name: "小明",
      blessing: "中秋快乐",
      x_ratio: 0.2,
      y_ratio: 0.3,
      scale: 1,
      avatar_url: "/api/photo/avatar/111",
    });
    expect(Number.isNaN(Date.parse(createdBody.entry.created_at))).toBe(false);

    const entries = await call("/api/photo/entries");
    const entriesBody = (await entries.json()) as EntriesResponse;
    expect(entriesBody.entries).toHaveLength(1);
    expect(entriesBody.entries[0]!.id).toBe(createdBody.entry.id);

    const me = await call("/api/photo/me", { token: "user" });
    const meBody = (await me.json()) as MeResponse;
    expect(meBody).toMatchObject({
      user_id: "111",
      username: "小明",
      is_admin: false,
      entry: { id: createdBody.entry.id, blessing: "中秋快乐" },
    });

    const updated = await call("/api/photo/entries", {
      token: "user",
      body: { blessing: "换个位置再留一次", x_ratio: 0.6, y_ratio: 0.7 },
    });
    const updatedBody = (await updated.json()) as EntryResponse;
    expect(updatedBody.entry.id).toBe(createdBody.entry.id);

    const afterUpdate = (await (await call("/api/photo/entries")).json()) as EntriesResponse;
    expect(afterUpdate.entries).toHaveLength(1);
    expect(afterUpdate.entries[0]).toMatchObject({
      id: createdBody.entry.id,
      blessing: "换个位置再留一次",
      x_ratio: 0.6,
      y_ratio: 0.7,
    });

    expect(await Bun.file(join(dataDir, "avatars", "111.png")).exists()).toBe(true);
    const rows = await db.select().from(photoEntries);
    expect(rows[0]).toMatchObject({ userId: "111", avatarPath: "avatars/111.png" });

    const avatar = await call("/api/photo/avatar/111");
    expect(avatar.status).toBe(200);
    expect(avatar.headers.get("content-type")).toBe("image/png");
    expect((await avatar.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  test("头像下载失败时返回旧的 502 文案且不写入留影", async () => {
    const { call, dataDir } = await setup({ avatarFails: true });

    const failed = await call("/api/photo/entries", {
      token: "user",
      body: { blessing: "头像坏了", x_ratio: 0.2, y_ratio: 0.3 },
    });
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ detail: "无法从 Discord 下载头像，请稍后重试" });

    const entries = (await (await call("/api/photo/entries")).json()) as EntriesResponse;
    expect(entries.entries).toEqual([]);
    expect(await Bun.file(join(dataDir, "avatars", "111.png")).exists()).toBe(false);
  });

  test("管理员保存禁区后，禁区与头像重叠都按旧文案拒绝", async () => {
    const { call } = await setup();

    const forbidden = await call("/api/photo/layout", {
      method: "PUT",
      token: "user",
      body: { strokes: [] },
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ detail: "仅管理员可编辑禁区" });

    const saved = await call("/api/photo/layout", {
      method: "PUT",
      token: "admin",
      body: { strokes: [{ radius: 0.05, points: [[0.5, 0.5]] }] },
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ success: true, strokes: 1 });

    const config = (await (await call("/api/photo/config")).json()) as {
      background_width: number;
      background_height: number;
      strokes: { radius: number; points: number[][] }[];
    };
    expect(config.background_width).toBe(BG_WIDTH);
    expect(config.background_height).toBe(BG_HEIGHT);
    expect(config.strokes).toEqual([{ radius: 0.05, points: [[0.5, 0.5]] }]);

    const inZone = await call("/api/photo/entries", {
      token: "user",
      body: { blessing: "这里放一下", x_ratio: 0.5, y_ratio: 0.5 },
    });
    expect(inZone.status).toBe(400);
    expect(ZONE_MESSAGES).toContain(((await inZone.json()) as { detail: string }).detail);

    const first = await call("/api/photo/entries", {
      token: "user",
      body: { blessing: "我先来", x_ratio: 0.2, y_ratio: 0.2 },
    });
    expect(first.status).toBe(200);

    const overlap = await call("/api/photo/entries", {
      token: "admin",
      body: { blessing: "挤一挤", x_ratio: 0.21, y_ratio: 0.21 },
    });
    expect(overlap.status).toBe(400);
    expect(OVERLAP_MESSAGES).toContain(((await overlap.json()) as { detail: string }).detail);

    // 自己原来的位置不算重叠，允许原地重新提交。
    const again = await call("/api/photo/entries", {
      token: "user",
      body: { blessing: "还是这里", x_ratio: 0.2, y_ratio: 0.2 },
    });
    expect(again.status).toBe(200);
  });

  test("按条目删除：非管理员 403，管理员成功，重复删除 404", async () => {
    const { call } = await setup();

    const userEntry = (await (
      await call("/api/photo/entries", {
        token: "user",
        body: { blessing: "用户留影", x_ratio: 0.2, y_ratio: 0.2 },
      })
    ).json()) as EntryResponse;
    const adminEntry = (await (
      await call("/api/photo/entries", {
        token: "admin",
        body: { blessing: "管理员留影", x_ratio: 0.8, y_ratio: 0.8 },
      })
    ).json()) as EntryResponse;

    const forbidden = await call(`/api/photo/entries/${adminEntry.entry.id}`, {
      method: "DELETE",
      token: "user",
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ detail: "仅管理员可删除他人留影" });

    const removed = await call(`/api/photo/entries/${adminEntry.entry.id}`, {
      method: "DELETE",
      token: "admin",
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ success: true, deleted: true });

    const missing = await call(`/api/photo/entries/${adminEntry.entry.id}`, {
      method: "DELETE",
      token: "admin",
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ detail: "留影不存在或已删除" });

    const own = await call("/api/photo/entries", { method: "DELETE", token: "user" });
    expect(await own.json()).toEqual({ success: true, deleted: true });
    const ownAgain = await call("/api/photo/entries", { method: "DELETE", token: "user" });
    expect(await ownAgain.json()).toEqual({ success: true, deleted: false });

    const left = (await (await call("/api/photo/entries")).json()) as EntriesResponse;
    expect(left.entries).toEqual([]);
    expect(userEntry.entry.id).toBeGreaterThan(0);
  });

  test("导出需要登录，缓存生效时数据未变不会重新合成", async () => {
    const { call, dataDir } = await setup();

    const unauth = await call("/api/photo/export");
    expect(unauth.status).toBe(401);

    await call("/api/photo/entries", {
      token: "user",
      body: { blessing: "导出测试", x_ratio: 0.4, y_ratio: 0.4 },
    });

    const first = await call("/api/photo/export", { token: "user" });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/png");
    expect(first.headers.get("content-disposition")).toBe(
      'attachment; filename="photo_wall_export.png"',
    );
    const firstBytes = Buffer.from(await first.arrayBuffer());
    const firstMeta = await sharp(firstBytes).metadata();
    expect(firstMeta.format).toBe("png");
    expect(firstMeta.width).toBe(BG_WIDTH);
    expect(firstMeta.height).toBe(BG_HEIGHT);

    // 缓存键只看条目与禁区；删掉头像文件后仍应返回上次合成结果。
    await rm(join(dataDir, "avatars", "111.png"));
    const second = await call("/api/photo/export", { token: "user" });
    const secondBytes = Buffer.from(await second.arrayBuffer());
    expect(secondBytes.equals(firstBytes)).toBe(true);

    const background = await call("/assets/background.jpg");
    expect(background.status).toBe(200);
    expect(background.headers.get("content-type")).toBe("image/jpeg");
  });
});
