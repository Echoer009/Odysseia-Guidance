import type { DiscordAuth } from "../discord.ts";
import { HttpError, json, type WebApp } from "../http.ts";

export interface LobbyDeps {
  auth: DiscordAuth;
  intents: { consume(userId: string): Promise<string | undefined> };
}

/** Activity 入口：换 token，读出用户点按钮时记下的小应用，前端据此打开对应页面。 */
export function createLobbyApp(deps: LobbyDeps): WebApp {
  return {
    name: "lobby",
    port: 8002,
    routes: [
      deps.auth.tokenRoute,
      {
        method: "GET",
        path: "/api/intent",
        // 旧前端只带 user_id 查询参数、不带 token；前端重做时改成按登录用户读取。
        async handler(req) {
          const userId = new URL(req.url).searchParams.get("user_id");
          if (!userId) throw new HttpError(422, "缺少 user_id");
          return json({ module: (await deps.intents.consume(userId)) ?? null });
        },
      },
    ],
  };
}
