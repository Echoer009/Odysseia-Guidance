import { mkdirSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { asc, eq } from "drizzle-orm";
import sharp from "sharp";
import { logger } from "@bg/core";
import { photoEntries, type Db } from "@bg/db";
import type { DiscordAuth, DiscordUser } from "../discord.ts";
import { HttpError, json, readJson, type Route, type WebApp } from "../http.ts";
import { avatarDiameterRatio, composePhoto } from "./photo-export.ts";

const WALL_TITLE = "中秋大合影";

// --- 输入约束（与旧代码一致） ---
const NAME_MAX = 20;
const BLESSING_MIN = 1;
const BLESSING_MAX = 100;

// 类脑娘口气的提示文案，随机展示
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

interface Stroke {
  radius: number;
  points: [number, number][];
}

type PhotoRow = typeof photoEntries.$inferSelect;

export interface PhotoDeps {
  db: Db;
  auth: DiscordAuth;
  dataDir: string;
  adminIds: readonly string[];
  fetch?: typeof fetch;
  random?: () => number;
}

function serializeEntry(row: PhotoRow) {
  return {
    id: row.id,
    user_id: row.userId,
    display_name: row.displayName,
    blessing: row.blessing,
    x_ratio: row.xRatio,
    y_ratio: row.yRatio,
    scale: row.scale,
    avatar_url: row.avatarPath ? `/api/photo/avatar/${row.userId}` : null,
    created_at: row.createdAt.toISOString(),
  };
}

function distanceToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  if (dx === 0 && dy === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function pickMessage(messages: readonly string[], random: () => number): string {
  return messages[Math.min(messages.length - 1, Math.floor(random() * messages.length))]!;
}

/** 坐标只接受数字与数字字符串；其它值按格式错误处理。 */
function toCoordinate(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function createPhotoApp(deps: PhotoDeps): WebApp {
  const dataDir = deps.dataDir;
  const avatarsDir = join(dataDir, "avatars");
  const backgroundPath = join(dataDir, "background.jpg");
  const layoutPath = join(dataDir, "layout.json");
  const http = deps.fetch ?? fetch;
  const random = deps.random ?? Math.random;

  mkdirSync(avatarsDir, { recursive: true });

  let backgroundCache: { mtimeMs: number; width: number; height: number } | undefined;

  // 旧代码按 mtime 缓存背景尺寸；图片替换后不用重启就能生效。
  async function backgroundSize(): Promise<{ width: number; height: number }> {
    try {
      const info = await stat(backgroundPath);
      if (backgroundCache?.mtimeMs === info.mtimeMs) return backgroundCache;
      const metadata = await sharp(backgroundPath).metadata();
      if (!metadata.width || !metadata.height) throw new Error("背景图缺少尺寸");
      backgroundCache = { mtimeMs: info.mtimeMs, width: metadata.width, height: metadata.height };
      return backgroundCache;
    } catch (error) {
      logger.warn({ err: error, path: backgroundPath }, "读取照片墙背景尺寸失败");
      return { width: 4, height: 3 };
    }
  }

  async function loadLayout(): Promise<Stroke[]> {
    try {
      const data = JSON.parse(await readFile(layoutPath, "utf8")) as { strokes?: unknown };
      if (!Array.isArray(data.strokes)) return [];
      const strokes: Stroke[] = [];
      for (const item of data.strokes) {
        if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
        if (!("radius" in item) || !("points" in item)) continue;
        const radius = item.radius;
        const points = item.points;
        if (typeof radius !== "number" || !Array.isArray(points) || points.length === 0) continue;
        const clean: [number, number][] = [];
        for (const point of points) {
          if (!Array.isArray(point) || point.length !== 2) continue;
          const [x, y] = point;
          if (typeof x === "number" && typeof y === "number") clean.push([x, y]);
        }
        if (clean.length > 0) strokes.push({ radius, points: clean });
      }
      return strokes;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
      logger.warn({ err: error, path: layoutPath }, "读取画笔禁区失败");
      return [];
    }
  }

  async function placementAllowed(xRatio: number, yRatio: number): Promise<boolean> {
    const strokes = await loadLayout();
    if (strokes.length === 0) return true;
    const { width, height } = await backgroundSize();
    const px = xRatio * width;
    const py = yRatio * height;
    for (const stroke of strokes) {
      const radius = stroke.radius * width;
      const points = stroke.points;
      if (points.length === 1) {
        const [x, y] = points[0]!;
        if (Math.hypot(px - x * width, py - y * height) <= radius) return false;
        continue;
      }
      for (let i = 0; i < points.length - 1; i += 1) {
        const a = points[i]!;
        const b = points[i + 1]!;
        if (distanceToSegment(px, py, a[0] * width, a[1] * height, b[0] * width, b[1] * height) <= radius) {
          return false;
        }
      }
    }
    return true;
  }

  async function cacheAvatar(user: DiscordUser): Promise<string> {
    // 默认头像索引按 Discord 的雪花算法取；测试假用户可能是非数字 id，落回 0。
    const defaultAvatarIndex = /^\d+$/.test(user.id)
      ? Number((BigInt(user.id) >> 22n) % 6n)
      : 0;
    const url = user.avatar
      ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
      : `https://cdn.discordapp.com/embed/avatars/${defaultAvatarIndex}.png`;

    let data: Buffer;
    try {
      const response = await http(url, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`Discord CDN 返回 ${response.status}`);
      data = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      logger.error({ err: error, userId: user.id }, "下载用户头像失败");
      throw new HttpError(502, "无法从 Discord 下载头像，请稍后重试");
    }

    await mkdir(avatarsDir, { recursive: true });
    await writeFile(join(avatarsDir, `${user.id}.png`), data);
    return `avatars/${user.id}.png`;
  }

  let cachedExport: { key: string; data: Buffer } | undefined;
  let pendingExport: { key: string; promise: Promise<Buffer> } | undefined;

  const routes: Route[] = [
    deps.auth.tokenRoute,
    {
      method: "GET",
      path: "/api/photo/config",
      async handler() {
        const [size, strokes, rows] = await Promise.all([
          backgroundSize(),
          loadLayout(),
          deps.db.select().from(photoEntries).orderBy(asc(photoEntries.id)),
        ]);
        return json({
          title: WALL_TITLE,
          background_url: "/assets/background.jpg",
          background_width: size.width,
          background_height: size.height,
          strokes,
          entries: rows.map(serializeEntry),
        });
      },
    },
    {
      method: "GET",
      path: "/api/photo/entries",
      async handler() {
        const rows = await deps.db.select().from(photoEntries).orderBy(asc(photoEntries.id));
        return json({ entries: rows.map(serializeEntry) });
      },
    },
    {
      method: "POST",
      path: "/api/photo/diag",
      async handler(req) {
        let body = "";
        try {
          body = await req.text();
        } catch {
          body = "<unparsable>";
        }
        logger.info({ body: body.slice(0, 2000) }, "[DIAG]");
        return json({ ok: true });
      },
    },
    {
      method: "POST",
      path: "/api/photo/entries",
      async handler(req) {
        const user = await deps.auth.user(req);
        const body = await readJson<{ blessing?: unknown; x_ratio?: unknown; y_ratio?: unknown }>(req);
        if (body === null || typeof body !== "object") throw new HttpError(422, "祝福不能为空");

        if (typeof body.blessing !== "string") throw new HttpError(422, "祝福不能为空");
        const blessing = body.blessing.trim();
        const blessingLength = [...blessing].length;
        if (blessingLength < BLESSING_MIN || blessingLength > BLESSING_MAX) {
          throw new HttpError(400, `祝福长度需在 ${BLESSING_MIN}-${BLESSING_MAX} 字之间`);
        }

        const xRaw = toCoordinate(body.x_ratio);
        const yRaw = toCoordinate(body.y_ratio);
        if (xRaw === undefined || yRaw === undefined) {
          throw new HttpError(422, "坐标格式错误");
        }
        const xRatio = Math.min(1, Math.max(0, xRaw));
        const yRatio = Math.min(1, Math.max(0, yRaw));

        if (!(await placementAllowed(xRatio, yRatio))) {
          throw new HttpError(400, pickMessage(ZONE_MESSAGES, random));
        }

        // 防重叠：与其他头像保持最小间距（自己已有的留影不算，允许换位置）
        const rows = await deps.db.select().from(photoEntries);
        const others = rows.filter((row) => row.userId !== user.id);
        if (others.length > 0) {
          const { width, height } = await backgroundSize();
          const gap = avatarDiameterRatio(others.length + 1) * 1.12 * width;
          const px = xRatio * width;
          const py = yRatio * height;
          for (const row of others) {
            if (Math.hypot(row.xRatio * width - px, row.yRatio * height - py) <= gap) {
              throw new HttpError(400, pickMessage(OVERLAP_MESSAGES, random));
            }
          }
        }

        // 名字取 Discord 昵称（global_name 优先，回退 username），截断到存储上限
        const displayName = [...(user.globalName || user.username || user.id)]
          .slice(0, NAME_MAX)
          .join("");
        const avatarPath = await cacheAvatar(user);

        const [row] = await deps.db
          .insert(photoEntries)
          .values({
            userId: user.id,
            displayName,
            blessing,
            xRatio,
            yRatio,
            scale: 1,
            avatarPath,
            createdAt: new Date(),
          })
          .onConflictDoUpdate({
            target: photoEntries.userId,
            set: {
              displayName,
              blessing,
              xRatio,
              yRatio,
              scale: 1,
              avatarPath,
              createdAt: new Date(),
            },
          })
          .returning();

        logger.info({ userId: user.id, xRatio, yRatio }, "用户已留影");
        return json({ success: true, entry: serializeEntry(row!) });
      },
    },
    {
      method: "GET",
      path: "/api/photo/me",
      async handler(req) {
        const user = await deps.auth.user(req);
        const [row] = await deps.db
          .select()
          .from(photoEntries)
          .where(eq(photoEntries.userId, user.id))
          .limit(1);
        return json({
          user_id: user.id,
          username: user.globalName || user.username || null,
          is_admin: deps.adminIds.includes(user.id),
          entry: row ? serializeEntry(row) : null,
        });
      },
    },
    {
      method: "DELETE",
      path: "/api/photo/entries",
      async handler(req) {
        const user = await deps.auth.user(req);
        const deleted = await deps.db
          .delete(photoEntries)
          .where(eq(photoEntries.userId, user.id))
          .returning({ id: photoEntries.id });
        return json({ success: true, deleted: deleted.length > 0 });
      },
    },
    {
      method: "GET",
      path: "/api/photo/layout",
      async handler() {
        return json({ strokes: await loadLayout() });
      },
    },
    {
      method: "PUT",
      path: "/api/photo/layout",
      async handler(req) {
        const user = await deps.auth.user(req);
        if (!deps.adminIds.includes(user.id)) throw new HttpError(403, "仅管理员可编辑禁区");

        const body = await readJson<{ strokes?: unknown }>(req);
        if (body === null || typeof body !== "object" || !("strokes" in body)) {
          throw new HttpError(400, "strokes 必须是笔划数组");
        }
        if (!Array.isArray(body.strokes)) throw new HttpError(400, "strokes 必须是笔划数组");

        const strokes: Stroke[] = [];
        for (const item of body.strokes) {
          if (item === null || typeof item !== "object" || Array.isArray(item)) {
            throw new HttpError(400, "笔划格式错误");
          }
          if (!("radius" in item)) {
            throw new HttpError(400, "笔宽格式错误");
          }
          const radiusRaw = item.radius;
          if (typeof radiusRaw !== "number" || !Number.isFinite(radiusRaw)) {
            throw new HttpError(400, "笔宽格式错误");
          }
          if (radiusRaw < 0.002 || radiusRaw > 0.2) {
            throw new HttpError(400, "笔宽需在 0.002-0.2 之间");
          }
          const pointsRaw = "points" in item ? item.points : undefined;
          if (!Array.isArray(pointsRaw) || pointsRaw.length === 0) {
            throw new HttpError(400, "笔划至少需要一个点");
          }
          const points: [number, number][] = [];
          for (const point of pointsRaw) {
            if (!Array.isArray(point)) throw new HttpError(400, "坐标格式错误");
            const x = toCoordinate(point[0]);
            const y = toCoordinate(point[1]);
            if (x === undefined || y === undefined) {
              throw new HttpError(400, "坐标格式错误");
            }
            if (x < 0 || x > 1 || y < 0 || y > 1) throw new HttpError(400, "坐标需在 0-1 之间");
            points.push([x, y]);
          }
          strokes.push({ radius: radiusRaw, points });
        }

        await writeFile(layoutPath, JSON.stringify({ strokes }), "utf8");
        logger.info({ userId: user.id, strokes: strokes.length }, "管理员更新了画笔禁区");
        return json({ success: true, strokes: strokes.length });
      },
    },
    {
      method: "DELETE",
      path: "/api/photo/entries/:id",
      async handler(req, params) {
        const user = await deps.auth.user(req);
        if (!deps.adminIds.includes(user.id)) throw new HttpError(403, "仅管理员可删除他人留影");
        const id = Number(params.id);
        if (!Number.isInteger(id)) throw new HttpError(422, "留影 ID 必须是整数");
        const deleted = await deps.db
          .delete(photoEntries)
          .where(eq(photoEntries.id, id))
          .returning({ id: photoEntries.id });
        if (deleted.length === 0) throw new HttpError(404, "留影不存在或已删除");
        logger.info({ userId: user.id, entryId: id }, "管理员删除了留影");
        return json({ success: true, deleted: true });
      },
    },
    {
      method: "GET",
      path: "/api/photo/avatar/:userId",
      async handler(_req, params) {
        const userId = Number(params.userId);
        if (!Number.isInteger(userId)) throw new HttpError(422, "用户 ID 必须是整数");
        // 旧库 avatar_path 是旧容器绝对路径，头像统一按 dataDir/avatars/<userId>.png 读。
        const file = Bun.file(join(avatarsDir, `${userId}.png`));
        if (!(await file.exists())) throw new HttpError(404, "Avatar not found");
        return new Response(file, { headers: { "Content-Type": "image/png" } });
      },
    },
    {
      method: "GET",
      path: "/api/photo/export",
      async handler(req) {
        await deps.auth.user(req);

        const rows = await deps.db.select().from(photoEntries).orderBy(asc(photoEntries.id));
        let latest = 0;
        let signature = "";
        for (const row of rows) {
          latest = Math.max(latest, row.createdAt.getTime());
          signature += `${row.id},${row.userId},${row.displayName},${row.blessing},${row.xRatio},${row.yRatio},${row.scale},${row.avatarPath ?? ""},${row.createdAt.getTime()};`;
        }
        const layoutMtime = await stat(layoutPath).then(
          (info) => info.mtimeMs,
          () => 0,
        );
        const key = `${rows.length}:${latest}:${layoutMtime}:${signature}`;

        let data: Buffer;
        if (cachedExport?.key === key) {
          data = cachedExport.data;
        } else {
          // 同一份数据同一时刻只合成一次，并发请求共享结果。
          if (pendingExport?.key !== key) {
            const pending = {
              key,
              promise: composePhoto({
                backgroundPath,
                dataDir,
                entries: rows.map((row) => ({
                  userId: row.userId,
                  displayName: row.displayName,
                  xRatio: row.xRatio,
                  yRatio: row.yRatio,
                })),
              })
                .then((png) => {
                  cachedExport = { key, data: png };
                  return png;
                })
                .finally(() => {
                  if (pendingExport === pending) pendingExport = undefined;
                }),
            };
            pendingExport = pending;
          }
          data = await pendingExport.promise;
        }

        return new Response(data, {
          headers: {
            "Content-Type": "image/png",
            "Content-Disposition": 'attachment; filename="photo_wall_export.png"',
          },
        });
      },
    },
  ];

  const extraRoutes: Route[] = [
    {
      method: "GET",
      path: "/assets/background.jpg",
      async handler() {
        const file = Bun.file(backgroundPath);
        if (!(await file.exists())) throw new HttpError(404, "Background not ready");
        return new Response(file, { headers: { "Content-Type": "image/jpeg" } });
      },
    },
  ];

  return { name: "photo", port: 8006, routes, extraRoutes };
}
