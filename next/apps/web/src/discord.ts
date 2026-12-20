import type { Snowflake } from "@bg/core";
import { HttpError, json, readJson, type Route } from "./http.ts";

const API = "https://discord.com/api";
/** 同一个 access token 短时间内反复请求，不必每次都问 Discord。 */
const USER_CACHE_MS = 5 * 60_000;

export interface DiscordUser {
  id: Snowflake;
  username: string;
  globalName: string | null;
  avatar: string | null;
}

export interface DiscordAuthDeps {
  clientId: string;
  clientSecret: string;
  botToken: string;
  guildId: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface DiscordAuth {
  /** POST /api/token：用 Activity 授权码换 access token，原样返回 Discord 的响应 */
  tokenRoute: Route;
  /** 读 `Authorization: Bearer`，向 Discord 确认身份；缺失或失效 → 401 */
  user(req: Request): Promise<DiscordUser>;
  /** 服务器昵称，没有昵称时回落到全局显示名、用户名；查不到返回 null */
  nickname(userId: Snowflake): Promise<string | null>;
}

interface RawUser {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

function toUser(raw: RawUser): DiscordUser {
  return { id: raw.id, username: raw.username, globalName: raw.global_name ?? null, avatar: raw.avatar ?? null };
}

export function createDiscordAuth(deps: DiscordAuthDeps): DiscordAuth {
  const http = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { user: DiscordUser; expiresAt: number }>();

  return {
    tokenRoute: {
      method: "POST",
      path: "/api/token",
      async handler(req) {
        const { code } = await readJson<{ code?: unknown }>(req);
        if (typeof code !== "string" || !code) throw new HttpError(422, "缺少 code");
        const response = await http(`${API}/oauth2/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: deps.clientId,
            client_secret: deps.clientSecret,
            grant_type: "authorization_code",
            code,
          }),
        });
        if (!response.ok) throw new HttpError(500, "Failed to exchange code with Discord");
        return json(await response.json());
      },
    },

    async user(req) {
      const header = req.headers.get("authorization") ?? "";
      const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
      if (!token) throw new HttpError(401, "Missing authentication token");
      const cached = cache.get(token);
      if (cached && cached.expiresAt > now()) return cached.user;
      const response = await http(`${API}/users/@me`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new HttpError(401, "Invalid or expired token");
      const user = toUser((await response.json()) as RawUser);
      if (cache.size >= 1000) {
        for (const [key, entry] of cache) if (entry.expiresAt <= now()) cache.delete(key);
      }
      cache.set(token, { user, expiresAt: now() + USER_CACHE_MS });
      return user;
    },

    async nickname(userId) {
      const response = await http(`${API}/guilds/${deps.guildId}/members/${userId}`, {
        headers: { Authorization: `Bot ${deps.botToken}` },
      });
      if (!response.ok) return null;
      const member = (await response.json()) as { nick?: string | null; user?: RawUser };
      return member.nick || member.user?.global_name || member.user?.username || null;
    },
  };
}
