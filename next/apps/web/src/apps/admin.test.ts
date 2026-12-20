import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDb, festivalContributions } from "@bg/db";
import { createFetchHandler } from "../http.ts";
import { createAdminAuth, SESSION_COOKIE } from "./admin-auth.ts";
import { createAdminApp } from "./admin.ts";

const SECRET = "test-admin-secret-0123456789";

function makeHandler(
  db: Awaited<ReturnType<typeof createTestDb>>,
  opts?: { legalDir?: string; fakeFetch?: typeof fetch; now?: () => Date },
) {
  const authDeps = {
    sessionSecret: SECRET,
    publicBaseUrl: "https://echonion.org/admin",
    clientId: "cid-1",
    clientSecret: "csec-1",
    botToken: "bot-tok",
    primaryGuildId: "g-1",
    developerUserIds: ["dev-1"],
    adminRoleIds: ["role-admin"],
    fetch: opts?.fakeFetch,
    now: opts?.now ? () => opts.now!().getTime() : undefined,
  };
  const auth = createAdminAuth(authDeps);
  const app = createAdminApp({
    db,
    auth: authDeps,
    guildIds: ["g-1"],
    legalDir: opts?.legalDir,
    now: opts?.now,
  });
  const distDir = mkdtempSync(join(tmpdir(), "bg-admin-dist-"));
  const fetchHandler = createFetchHandler(app, distDir);
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(auth.createSessionToken("dev-1"))}`;
  return {
    fetchHandler,
    cookie,
    auth,
    cleanup: () => rmSync(distDir, { recursive: true, force: true }),
  };
}

async function reqJson(
  handler: (req: Request) => Promise<Response>,
  path: string,
  init: { method?: string; cookie?: string; body?: unknown } = {},
) {
  const headers = new Headers();
  if (init.cookie) headers.set("Cookie", init.cookie);
  let body: string | undefined;
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.body);
  }
  const resp = await handler(
    new Request(`http://localhost:8004${path}`, { method: init.method ?? "GET", headers, body }),
  );
  const text = await resp.text();
  return { status: resp.status, headers: resp.headers, data: text ? JSON.parse(text) : null };
}

describe("管理后台鉴权与 OAuth", () => {
  test("未携带 cookie 拒绝访问受保护接口，有效签名 cookie 通过", async () => {
    const db = await createTestDb();
    const { fetchHandler, cookie, cleanup } = makeHandler(db);
    try {
      const unauth = await reqJson(fetchHandler, "/api/me");
      expect(unauth.status).toBe(401);

      const me = await reqJson(fetchHandler, "/api/me", { cookie });
      expect(me.status).toBe(200);
      expect(me.data).toEqual({ user_id: "dev-1" });

      const tampered = await reqJson(fetchHandler, "/api/me", {
        cookie: `${SESSION_COOKIE}=dev-1.9999999999.deadbeef`,
      });
      expect(tampered.status).toBe(401);
    } finally {
      cleanup();
    }
  });

  test("OAuth 登录跳转、校验 state、换 token、身份组校验与发 cookie", async () => {
    const db = await createTestDb();
    const fakeFetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "at-1" });
      }
      if (url.endsWith("/users/@me")) {
        return Response.json({ id: "mod-9" });
      }
      if (url.includes("/guilds/g-1/members/mod-9")) {
        return Response.json({ roles: ["role-admin"] });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const { fetchHandler, cleanup } = makeHandler(db, { fakeFetch });
    try {
      const loginResp = await fetchHandler(new Request("http://localhost:8004/api/auth/login"));
      expect(loginResp.status).toBe(302);
      const location = new URL(loginResp.headers.get("location")!);
      expect(location.origin).toBe("https://discord.com");
      const state = location.searchParams.get("state")!;
      expect(state).toBeTruthy();

      const badState = await fetchHandler(
        new Request("http://localhost:8004/callback?code=abc&state=bad.state.sig"),
      );
      expect(badState.status).toBe(400);

      const okCb = await fetchHandler(
        new Request(`http://localhost:8004/callback?code=abc&state=${encodeURIComponent(state)}`),
      );
      expect(okCb.status).toBe(302);
      expect(okCb.headers.get("location")).toBe("https://echonion.org/admin/");
      const setCookie = okCb.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`${SESSION_COOKIE}=`);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("Secure");

      const cookiePair = setCookie.split(";")[0]!;
      const me = await reqJson(fetchHandler, "/api/me", { cookie: cookiePair });
      expect(me.status).toBe(200);
      expect(me.data).toEqual({ user_id: "mod-9" });
    } finally {
      cleanup();
    }
  });

  test("公开法律页免登录访问，路径穿越被拦截", async () => {
    const db = await createTestDb();
    const legalDir = mkdtempSync(join(tmpdir(), "bg-legal-"));
    writeFileSync(join(legalDir, "privacy-policy.html"), "<h1>Privacy</h1>");
    const { fetchHandler, cleanup } = makeHandler(db, { legalDir });
    try {
      const ok = await fetchHandler(new Request("http://localhost:8004/legal/privacy-policy"));
      expect(ok.status).toBe(200);
      expect(await ok.text()).toContain("Privacy");

      const bad = await fetchHandler(new Request("http://localhost:8004/legal/other"));
      expect(bad.status).toBe(404);
    } finally {
      cleanup();
      rmSync(legalDir, { recursive: true, force: true });
    }
  });
});

describe("管理后台业务接口", () => {
  test("全局开关、工具禁用保护、敏感词、冷却、暖贴与审计日志", async () => {
    const db = await createTestDb();
    const { fetchHandler, cookie, cleanup } = makeHandler(db);
    try {
      const updated = await reqJson(fetchHandler, "/api/settings/global", {
        method: "PUT",
        cookie,
        body: { chat_enabled: false, feeding_command_enabled: false, warm_up_enabled: false, reply_delay_seconds: 15 },
      });
      expect(updated.status).toBe(200);
      expect(updated.data).toEqual({
        chat_enabled: false,
        feeding_command_enabled: false,
        warm_up_enabled: false,
        reply_delay_seconds: 15,
      });

      const protectedReject = await reqJson(fetchHandler, "/api/tools", {
        method: "PUT",
        cookie,
        body: { disabled_tools: ["issue_user_warning"] },
      });
      expect(protectedReject.status).toBe(400);

      const toolsOk = await reqJson(fetchHandler, "/api/tools", {
        method: "PUT",
        cookie,
        body: { disabled_tools: ["tarot_reading"] },
      });
      expect(toolsOk.status).toBe(200);
      const tarot = toolsOk.data.find((t: { name: string }) => t.name === "tarot_reading");
      expect(tarot.enabled).toBe(false);

      const addKw = await reqJson(fetchHandler, "/api/filter/keywords", {
        method: "POST",
        cookie,
        body: { keyword: "  BadWord  ", ignore: false },
      });
      expect(addKw.data.keywords).toContain("badword");

      const delKw = await reqJson(fetchHandler, "/api/filter/keywords/badword", {
        method: "DELETE",
        cookie,
      });
      expect(delKw.data.keywords).not.toContain("badword");

      const cdPut = await reqJson(fetchHandler, "/api/cooldown/channels", {
        method: "PUT",
        cookie,
        body: { guild_id: "g-1", entity_id: "ch-1", chat_enabled: true, cooldown_seconds: 10 },
      });
      expect(cdPut.status).toBe(200);
      const cdList = await reqJson(fetchHandler, "/api/cooldown/channels", { cookie });
      expect(cdList.data).toHaveLength(1);
      expect(cdList.data[0].cooldown_seconds).toBe(10);

      const wuPut = await reqJson(fetchHandler, "/api/warmup/channels", {
        method: "PUT",
        cookie,
        body: { guild_id: "g-1", channel_ids: ["ch-1", "ch-2"] },
      });
      expect(wuPut.data.channel_ids).toEqual(["ch-1", "ch-2"]);

      const audit = await reqJson(fetchHandler, "/api/audit?page_size=20", { cookie });
      expect(audit.data.total).toBeGreaterThanOrEqual(5);
    } finally {
      cleanup();
    }
  });

  test("经济调账、商店公告、封禁/禁言、帖子指令、人设与调参覆盖", async () => {
    const db = await createTestDb();
    const { fetchHandler, cookie, cleanup } = makeHandler(db);
    try {
      const add = await reqJson(fetchHandler, "/api/economy/adjust", {
        method: "POST",
        cookie,
        body: { user_id: "u-1", amount: 200, reason: "补偿" },
      });
      expect(add.status).toBe(200);
      expect(add.data.new_balance).toBe(200);

      const overdraw = await reqJson(fetchHandler, "/api/economy/adjust", {
        method: "POST",
        cookie,
        body: { user_id: "u-1", amount: -500, reason: "多扣" },
      });
      expect(overdraw.status).toBe(400);

      await reqJson(fetchHandler, "/api/shop/announcement", {
        method: "PUT",
        cookie,
        body: { content: "新公告" },
      });
      const ann = await reqJson(fetchHandler, "/api/shop/announcement", { cookie });
      expect(ann.data.content).toBe("新公告");

      await reqJson(fetchHandler, "/api/moderation/blacklist", {
        method: "POST",
        cookie,
        body: { user_id: "u-bad", scope: "global", duration_minutes: 60 },
      });
      const bl = await reqJson(fetchHandler, "/api/moderation/blacklist", { cookie });
      expect(bl.data).toHaveLength(1);
      await reqJson(fetchHandler, `/api/moderation/blacklist/${bl.data[0].id}`, {
        method: "DELETE",
        cookie,
      });
      expect((await reqJson(fetchHandler, "/api/moderation/blacklist", { cookie })).data).toHaveLength(0);

      await reqJson(fetchHandler, "/api/moderation/muted", {
        method: "POST",
        cookie,
        body: { channel_id: "c-mute", duration_minutes: 30 },
      });
      expect((await reqJson(fetchHandler, "/api/moderation/muted", { cookie })).data).toHaveLength(1);

      const createdInst = await reqJson(fetchHandler, "/api/instructions", {
        method: "POST",
        cookie,
        body: { scope_type: "thread", scope_id: "th-1", content: "这是公益站" },
      });
      expect(createdInst.status).toBe(201);
      const updatedInst = await reqJson(fetchHandler, `/api/instructions/${createdInst.data.id}`, {
        method: "PUT",
        cookie,
        body: { enabled: false },
      });
      expect(updatedInst.data.enabled).toBe(false);

      const personaBefore = await reqJson(fetchHandler, "/api/persona", { cookie });
      const firstKey = personaBefore.data.items[0].key as string;
      await reqJson(fetchHandler, `/api/persona/${encodeURIComponent(firstKey)}`, {
        method: "PUT",
        cookie,
        body: { value: "自定义人设" },
      });
      const personaAfter = await reqJson(fetchHandler, "/api/persona", { cookie });
      expect(personaAfter.data.items[0].overridden).toBe(true);
      expect(personaAfter.data.items[0].value).toBe("自定义人设");

      await reqJson(fetchHandler, `/api/config/overrides/${encodeURIComponent("reply.dm_threshold")}`, {
        method: "PUT",
        cookie,
        body: { value: 900 },
      });
      const cfg = await reqJson(fetchHandler, "/api/config/overrides", { cookie });
      const dmItem = cfg.data.items.find((i: { key: string }) => i.key === "reply.dm_threshold");
      expect(dmItem.effective).toBe(900);
      expect(dmItem.overridden).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("节日控制、结算与通用数据管理 CRUD（含软删与只读拦截）", async () => {
    const db = await createTestDb();
    const { fetchHandler, cookie, cleanup } = makeHandler(db);
    try {
      const festList = await reqJson(fetchHandler, "/api/festivals", { cookie });
      expect(festList.status).toBe(200);
      const factionFest = festList.data.items.find(
        (f: { factions: unknown[] }) => f.factions.length > 0,
      );
      expect(factionFest).toBeTruthy();

      await reqJson(fetchHandler, `/api/festivals/${factionFest.id}/state`, {
        method: "PATCH",
        cookie,
        body: { enabled: true },
      });
      await db.insert(festivalContributions).values({
        festivalId: factionFest.id,
        factionId: factionFest.factions[0].id,
        userId: "u-1",
        itemId: "item-1",
        points: 100,
      });
      const settled = await reqJson(fetchHandler, `/api/festivals/${factionFest.id}/settle`, {
        method: "POST",
        cookie,
      });
      expect(settled.status).toBe(200);
      expect(settled.data.winner_faction_id).toBe(factionFest.factions[0].id);

      // 通用 CRUD: shop_items 创建、搜索、更新、软删
      const created = await reqJson(fetchHandler, "/api/data/shop_items", {
        method: "POST",
        cookie,
        body: { name: "向日葵", price: 88, category: "礼物", target: "self", available: true },
      });
      expect(created.status).toBe(201);
      const list = await reqJson(fetchHandler, "/api/data/shop_items?q=向日葵", { cookie });
      expect(list.data.total).toBe(1);
      expect(list.data.items[0].price).toBe(88);

      const del = await reqJson(fetchHandler, `/api/data/shop_items/${created.data.id}`, {
        method: "DELETE",
        cookie,
      });
      expect(del.status).toBe(200);
      const afterDel = await reqJson(fetchHandler, "/api/data/shop_items?q=向日葵", { cookie });
      expect(afterDel.data.items[0].available).toBe(false);

      // 只读资源拒绝写入
      const ro = await reqJson(fetchHandler, "/api/data/transactions", {
        method: "POST",
        cookie,
        body: { userId: "u-1", amount: 1, reason: "x" },
      });
      expect(ro.status).toBe(400);

      // 总览接口
      const overview = await reqJson(fetchHandler, "/api/stats/overview", { cookie });
      expect(overview.status).toBe(200);
      expect(overview.data.shop_items_count).toBe(1);
    } finally {
      cleanup();
    }
  });
});
