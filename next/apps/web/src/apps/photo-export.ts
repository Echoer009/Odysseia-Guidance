import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";

/** 与旧合成器同一套配色，前端/服务端视觉保持一致。 */
const LABEL_BG = "rgba(8,13,32,0.7843)"; // 旧值 (8, 13, 32, 200)
const LABEL_TEXT = "#F4ECD6";
const GOLD = "#E8C97A";
const PLACEHOLDER_BG = "#182444";
const FONT_FAMILY = "'Noto Sans CJK SC', sans-serif";

export interface PhotoExportEntry {
  userId: string;
  displayName: string;
  xRatio: number;
  yRatio: number;
}

/** 头像直径（相对图片宽度的比例）随人数自适应，与前端同一梯度。 */
export function avatarDiameterRatio(count: number): number {
  if (count < 20) return 0.045;
  if (count < 50) return 0.038;
  if (count < 100) return 0.031;
  if (count < 200) return 0.026;
  return 0.022;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function circularAvatar(avatar: Buffer, diameter: number): Promise<Buffer> {
  // 一像素内缩的圆形遮罩，避免最外圈被裁掉。
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${diameter}" height="${diameter}">` +
      `<circle cx="${diameter / 2}" cy="${diameter / 2}" r="${(diameter - 1) / 2}" fill="#fff"/>` +
      `</svg>`,
  );
  return sharp(avatar)
    .resize(diameter, diameter, { fit: "cover" })
    .ensureAlpha()
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
}

/** 无头像时的占位贴纸：深蓝圆面 + 名字首字，与旧合成器同款。 */
async function placeholderAvatar(displayName: string, diameter: number): Promise<Buffer> {
  const fontSize = Math.max(14, Math.trunc(diameter * 0.42));
  const radius = (diameter - 1) / 2;
  const initial = [...displayName.trim()][0] ?? "?";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${diameter}" height="${diameter}">` +
    `<circle cx="${diameter / 2}" cy="${diameter / 2}" r="${radius}" fill="${PLACEHOLDER_BG}"/>` +
    `<text x="${diameter / 2}" y="${diameter / 2}" font-family="${FONT_FAMILY}" font-size="${fontSize}" ` +
    `fill="${GOLD}" text-anchor="middle" dominant-baseline="central">` +
    escapeXml(initial) +
    `</text></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function avatarSticker(
  dataDir: string,
  userId: string,
  displayName: string,
  diameter: number,
): Promise<Buffer> {
  try {
    // 旧库里的 avatar_path 是旧容器绝对路径，没有迁移价值；头像统一按用户 id 定位。
    const avatar = await readFile(join(dataDir, "avatars", `${userId}.png`));
    return await circularAvatar(avatar, diameter);
  } catch {
    // 头像缺文件或损坏时整张合影仍要能导出，退回占位贴纸（旧逻辑一致）。
    return placeholderAvatar(displayName, diameter);
  }
}

/** 估算文字宽度：Pillow 能测量字形，SVG 这边用字符类别近似，避免标签被裁切。 */
function estimatedTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) {
    width += (char.codePointAt(0) ?? 0) >= 0x2e80 ? fontSize : fontSize * 0.56;
  }
  return width;
}

function nameLabelMarkup(name: string, cx: number, top: number, diameter: number): string {
  const fontSize = Math.max(13, Math.trunc(diameter * 0.26));
  const text = [...name.trim()].slice(0, 20).join("") || "?";
  const boxWidth = estimatedTextWidth(text, fontSize) + 16;
  const boxHeight = fontSize + 10;
  const left = cx - boxWidth / 2;
  return (
    `<g transform="translate(${left} ${top})">` +
    `<rect width="${boxWidth}" height="${boxHeight}" rx="${boxHeight / 2}" fill="${LABEL_BG}"/>` +
    `<text x="${boxWidth / 2}" y="${boxHeight / 2}" font-family="${FONT_FAMILY}" font-size="${fontSize}" ` +
    `fill="${LABEL_TEXT}" text-anchor="middle" dominant-baseline="central">` +
    escapeXml(text) +
    `</text></g>`
  );
}

export interface ComposePhotoInput {
  backgroundPath: string;
  dataDir: string;
  entries: readonly PhotoExportEntry[];
}

/** 背景 + 圆形头像（无边框）+ 名字小标签，所见即所得，不额外添加任何元素。 */
export async function composePhoto(input: ComposePhotoInput): Promise<Buffer> {
  const background = await readFile(input.backgroundPath);
  const metadata = await sharp(background).metadata();
  const width = metadata.width;
  const height = metadata.height;
  if (!width || !height) throw new Error("背景图没有有效尺寸");

  const diameter = Math.max(1, Math.trunc(avatarDiameterRatio(input.entries.length) * width));
  const layers: { input: Buffer; left: number; top: number }[] = [];
  const labels: string[] = [];

  for (const entry of input.entries) {
    const cx = entry.xRatio * width;
    const cy = entry.yRatio * height;
    layers.push({
      input: await avatarSticker(input.dataDir, entry.userId, entry.displayName, diameter),
      left: Math.trunc(cx - diameter / 2),
      top: Math.trunc(cy - diameter / 2),
    });
    labels.push(nameLabelMarkup(entry.displayName, cx, cy + diameter / 2 + 6, diameter));
  }

  // 所有名字画在同一张透明画布上，导出时只光栅化一次文字。
  if (labels.length > 0) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${labels.join("")}</svg>`;
    layers.push({ input: Buffer.from(svg), left: 0, top: 0 });
  }

  return sharp(background).composite(layers).removeAlpha().png().toBuffer();
}
