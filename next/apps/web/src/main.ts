import { loadWebConfig, logger } from "@bg/core";
import { createActivityIntentRepo, createDb } from "@bg/db";
import { DEFAULT_IDENTITY } from "@bg/agent";
import { createDiscordAuth } from "./discord.ts";
import { createFetchHandler, type WebApp } from "./http.ts";
import { createLobbyApp } from "./apps/lobby.ts";
import { createGuidanceApp } from "./apps/guidance.ts";
import { createDiaryApp } from "./apps/diary.ts";
import { createBlackjackApp } from "./apps/blackjack.ts";
import { createAdminApp } from "./apps/admin.ts";

const config = loadWebConfig();
const db = createDb(config.DATABASE_URL);
const guildIds = config.GUILD_ID.split(",").map((s) => s.trim()).filter(Boolean);
const primaryGuildId = guildIds[0] ?? "";
const auth = createDiscordAuth({
  clientId: config.VITE_DISCORD_CLIENT_ID,
  clientSecret: config.DISCORD_CLIENT_SECRET,
  botToken: config.DISCORD_TOKEN,
  guildId: primaryGuildId,
});

// 每个小应用一个端口，与旧容器端口一致，切换时 Caddy 只改上游主机名。
const apps: WebApp[] = [
  createLobbyApp({ auth, intents: createActivityIntentRepo(db) }),
  createGuidanceApp(auth),
  createDiaryApp({ db, auth, identity: DEFAULT_IDENTITY }),
  createBlackjackApp({ db, auth }),
  // 节日小应用（apps/riddle.ts 灯谜、apps/photo.ts 合影墙）平时不启动，过节时加回这里。
];

if (config.ADMIN_SESSION_SECRET) {
  apps.push(
    createAdminApp({
      db,
      guildIds,
      legalDir: config.LEGAL_DIR || undefined,
      auth: {
        sessionSecret: config.ADMIN_SESSION_SECRET,
        publicBaseUrl: config.ADMIN_PUBLIC_BASE_URL,
        clientId: config.ADMIN_DISCORD_CLIENT_ID || config.VITE_DISCORD_CLIENT_ID,
        clientSecret: config.DISCORD_CLIENT_SECRET,
        botToken: config.DISCORD_TOKEN,
        primaryGuildId,
        developerUserIds: config.DEVELOPER_USER_IDS,
        adminRoleIds: config.ADMIN_ROLE_IDS,
      },
    }),
  );
} else {
  logger.warn("未设置 ADMIN_SESSION_SECRET，管理后台（8004）未启动");
}

for (const app of apps) {
  Bun.serve({ port: app.port, fetch: createFetchHandler(app, config.WEB_DIST_DIR) });
  logger.info({ app: app.name, port: app.port }, "小应用已启动");
}
