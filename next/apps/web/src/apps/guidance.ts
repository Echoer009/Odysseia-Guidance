import type { DiscordAuth } from "../discord.ts";
import { json, type Route, type WebApp } from "../http.ts";

/** GET /api/user：引导和日记都只要用户 id 和服务器昵称 */
export function userRoute(auth: DiscordAuth): Route {
  return {
    method: "GET",
    path: "/api/user",
    async handler(req) {
      const user = await auth.user(req);
      return json({ user_id: user.id, username: await auth.nickname(user.id) });
    },
  };
}

/** 新人引导：页面内容都在前端，后端只负责登录 */
export function createGuidanceApp(auth: DiscordAuth): WebApp {
  return { name: "guidance", port: 8001, routes: [auth.tokenRoute, userRoute(auth)] };
}
