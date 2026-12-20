import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { HttpError, json, type Handler, type Params, type Route } from "../http.ts";

const DISCORD_API = "https://discord.com/api";
export const SESSION_COOKIE = "admin_session";
export const SESSION_TTL_SECONDS = 7 * 24 * 3600;
export const STATE_TTL_SECONDS = 600;

export interface AdminAuthDeps {
  sessionSecret: string;
  publicBaseUrl: string;
  clientId: string;
  clientSecret: string;
  botToken: string;
  /** 主服务器 ID（用于查成员身份组） */
  primaryGuildId: string;
  developerUserIds: readonly string[];
  adminRoleIds: readonly string[];
  fetch?: typeof fetch;
  now?: () => number;
}

export interface AdminAuth {
  routes: Route[];
  requireAdmin(req: Request): string;
  protect(handler: (req: Request, params: Params, adminUserId: string) => Response | Promise<Response>): Handler;
  createSessionToken(userId: string): string;
  verifySessionToken(token: string): string | null;
}

function hmacHex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function formatCookie(name: string, value: string, opts: { maxAge: number; secure: boolean }): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${opts.maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

function resolvePublicBase(req: Request, configured: string): string {
  if (configured.trim()) return configured.trim().replace(/\/+$/, "");
  const proto = req.headers.get("x-forwarded-proto") || new URL(req.url).protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost:8004";
  return `${proto}://${host}/admin`;
}

export function createAdminAuth(deps: AdminAuthDeps): AdminAuth {
  if (!deps.sessionSecret) {
    throw new Error("未配置 ADMIN_SESSION_SECRET，管理后台拒绝启动");
  }
  const http = deps.fetch ?? fetch;
  const nowSec = () => Math.floor((deps.now ?? Date.now)() / 1000);
  const devSet = new Set(deps.developerUserIds);
  const roleSet = new Set(deps.adminRoleIds);

  function createSessionToken(userId: string): string {
    const exp = nowSec() + SESSION_TTL_SECONDS;
    const payload = `${userId}.${exp}`;
    return `${payload}.${hmacHex(deps.sessionSecret, payload)}`;
  }

  function verifySessionToken(token: string): string | null {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [userId, expStr, sig] = parts as [string, string, string];
    if (!userId || !expStr || !sig) return null;
    const expected = hmacHex(deps.sessionSecret, `${userId}.${expStr}`);
    if (!safeEqualHex(sig, expected)) return null;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp < nowSec()) return null;
    return userId;
  }

  function createOAuthState(): string {
    const nonce = randomBytes(24).toString("base64url");
    const exp = nowSec() + STATE_TTL_SECONDS;
    const payload = `${nonce}.${exp}`;
    return `${payload}.${hmacHex(deps.sessionSecret, `state:${payload}`)}`;
  }

  function verifyOAuthState(state: string): boolean {
    const parts = state.split(".");
    if (parts.length !== 3) return false;
    const [nonce, expStr, sig] = parts as [string, string, string];
    if (!nonce || !expStr || !sig) return false;
    const expected = hmacHex(deps.sessionSecret, `state:${nonce}.${expStr}`);
    if (!safeEqualHex(sig, expected)) return false;
    const exp = Number(expStr);
    return Number.isFinite(exp) && exp >= nowSec();
  }

  async function hasAdminRole(userId: string): Promise<boolean> {
    if (roleSet.size === 0 || !deps.primaryGuildId || !deps.botToken) return false;
    try {
      const resp = await http(`${DISCORD_API}/guilds/${deps.primaryGuildId}/members/${userId}`, {
        headers: { Authorization: `Bot ${deps.botToken}` },
      });
      if (!resp.ok) return false;
      const member = (await resp.json()) as { roles?: string[] };
      return Array.isArray(member.roles) && member.roles.some((r) => roleSet.has(String(r)));
    } catch {
      return false;
    }
  }

  function requireAdmin(req: Request): string {
    const raw = parseCookie(req.headers.get("cookie"), SESSION_COOKIE);
    if (!raw) throw new HttpError(401, "未登录或会话已过期");
    const userId = verifySessionToken(raw);
    if (!userId) throw new HttpError(401, "未登录或会话已过期");
    return userId;
  }

  function protect(
    handler: (req: Request, params: Params, adminUserId: string) => Response | Promise<Response>,
  ): Handler {
    return (req, params) => {
      const adminUserId = requireAdmin(req);
      return handler(req, params, adminUserId);
    };
  }

  const handleCallback: Handler = async (req) => {
    const url = new URL(req.url);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state) throw new HttpError(400, "缺少 code 或 state 参数");
    if (!verifyOAuthState(state)) throw new HttpError(400, "登录状态校验失败，请重新登录");
    if (!deps.clientId || !deps.clientSecret) {
      throw new HttpError(500, "Discord OAuth 未配置完整");
    }

    const base = resolvePublicBase(req, deps.publicBaseUrl);
    const redirectUri = `${base}/callback`;

    const tokenResp = await http(`${DISCORD_API}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: deps.clientId,
        client_secret: deps.clientSecret,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }),
    });
    if (!tokenResp.ok) throw new HttpError(502, "Discord 授权码换取失败");
    const tokenData = (await tokenResp.json()) as { access_token?: string };
    if (!tokenData.access_token) throw new HttpError(502, "Discord 未返回 access_token");

    const userResp = await http(`${DISCORD_API}/users/@me`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!userResp.ok) throw new HttpError(502, "获取 Discord 用户信息失败");
    const user = (await userResp.json()) as { id?: string };
    const userId = user.id ? String(user.id) : "";
    if (!userId) throw new HttpError(502, "Discord 用户信息缺少 id");

    const allowed = devSet.has(userId) || (await hasAdminRole(userId));
    if (!allowed) throw new HttpError(403, "您没有管理员权限");

    const sessionToken = createSessionToken(userId);
    const location = deps.publicBaseUrl.trim() ? `${base}/` : "/";
    return new Response(null, {
      status: 302,
      headers: {
        Location: location,
        "Set-Cookie": formatCookie(SESSION_COOKIE, sessionToken, {
          maxAge: SESSION_TTL_SECONDS,
          secure: base.startsWith("https"),
        }),
      },
    });
  };

  const routes: Route[] = [
    {
      method: "GET",
      path: "/api/auth/login",
      handler(req) {
        if (!deps.clientId || !deps.clientSecret) {
          throw new HttpError(500, "Discord OAuth 未配置完整");
        }
        const base = resolvePublicBase(req, deps.publicBaseUrl);
        const state = createOAuthState();
        const params = new URLSearchParams({
          client_id: deps.clientId,
          redirect_uri: `${base}/callback`,
          response_type: "code",
          scope: "identify",
          state,
        });
        return new Response(null, {
          status: 302,
          headers: { Location: `https://discord.com/oauth2/authorize?${params.toString()}` },
        });
      },
    },
    { method: "GET", path: "/api/callback", handler: handleCallback },
    { method: "GET", path: "/callback", handler: handleCallback },
    {
      method: "GET",
      path: "/api/me",
      handler: protect((_req, _params, userId) => json({ user_id: userId })),
    },
    {
      method: "POST",
      path: "/api/auth/logout",
      handler: protect((req) => {
        const base = resolvePublicBase(req, deps.publicBaseUrl);
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": formatCookie(SESSION_COOKIE, "", {
              maxAge: 0,
              secure: base.startsWith("https"),
            }),
          },
        });
      }),
    },
  ];

  return { routes, requireAdmin, protect, createSessionToken, verifySessionToken };
}
