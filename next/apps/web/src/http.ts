import { join, normalize, sep } from "node:path";
import { logger, UserError } from "@bg/core";

/** 旧 FastAPI 的错误体是 `{ detail }`，前端据此显示，保持一致。 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Params = Record<string, string>;
export type Handler = (req: Request, params: Params) => Response | Promise<Response>;

export interface Route {
  method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** 形如 `/api/photo/entries/:id` */
  path: string;
  handler: Handler;
}

export interface WebApp {
  /** 也是前端产物在 WEB_DIST_DIR 下的子目录名 */
  name: string;
  port: number;
  routes: Route[];
  /** 自己处理的非 API 路径（例如合影墙背景图），优先于静态文件 */
  extraRoutes?: Route[];
  /** 覆盖静态文件根目录（不走 WEB_DIST_DIR/<name> 时用） */
  staticDir?: string;
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

export async function readJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(422, "请求体不是合法 JSON");
  }
}

interface CompiledRoute {
  method: string;
  parts: string[];
  handler: Handler;
}

function compile(route: Route): CompiledRoute {
  return { method: route.method, parts: route.path.split("/").filter(Boolean), handler: route.handler };
}

function match(route: CompiledRoute, method: string, parts: string[]): Params | undefined {
  if (route.method !== method || route.parts.length !== parts.length) return undefined;
  const params: Params = {};
  for (let i = 0; i < parts.length; i += 1) {
    const expected = route.parts[i]!;
    const actual = parts[i]!;
    if (expected.startsWith(":")) params[expected.slice(1)] = decodeURIComponent(actual);
    else if (expected !== actual) return undefined;
  }
  return params;
}

function errorResponse(app: string, req: Request, error: unknown): Response {
  if (error instanceof HttpError) return json({ detail: error.message }, error.status);
  if (error instanceof UserError) return json({ detail: error.message }, 400);
  logger.error({ err: error, app, method: req.method, url: req.url }, "请求处理失败");
  return json({ detail: "服务器内部错误" }, 500);
}

/** 前端是单页应用：有文件就返回文件，无扩展名路径回 index.html 交给前端路由，未知静态资源 404。 */
async function serveStatic(root: string, pathname: string): Promise<Response> {
  const target = normalize(join(root, decodeURIComponent(pathname)));
  if (target.startsWith(root + sep)) {
    const file = Bun.file(target);
    if ((await file.exists()) && !target.endsWith(sep)) return new Response(file);
    const base = target.slice(target.lastIndexOf(sep) + 1);
    if (base.includes(".")) return json({ detail: "Not Found" }, 404);
  }
  return new Response(Bun.file(join(root, "index.html")), {
    headers: { "Cache-Control": "no-cache" },
  });
}

export function createFetchHandler(app: WebApp, distDir: string): (req: Request) => Promise<Response> {
  const routes = [...(app.extraRoutes ?? []), ...app.routes].map(compile);
  const root = normalize(app.staticDir ?? join(distDir, app.name));
  return async (req) => {
    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean);
    try {
      for (const route of routes) {
        const params = match(route, req.method, parts);
        if (params) return await route.handler(req, params);
      }
      if (parts[0] === "api") return json({ detail: "Not Found" }, 404);
      if (req.method !== "GET" && req.method !== "HEAD") return json({ detail: "Method Not Allowed" }, 405);
      return await serveStatic(root, url.pathname);
    } catch (error) {
      return errorResponse(app.name, req, error);
    }
  };
}
