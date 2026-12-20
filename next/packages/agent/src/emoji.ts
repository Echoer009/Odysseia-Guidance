// 迁移自旧系统 src/chat/config/emoji_config.py 与 src/chat/utils/emoji_normalize.py。
// 新架构没有活动/派系系统，因此只保留默认表情包；旧的活动专属包属于未迁移范围。

interface EmojiMapping {
  placeholder: string;
  replacements: string[];
}

const EMOJI_MAPPINGS: EmojiMapping[] = [
  { placeholder: "微笑", replacements: ["<:xianhua:1410752700702003210>"] },
  { placeholder: "伤心", replacements: ["<:shang_xin:1413095411601637479>"] },
  { placeholder: "生气", replacements: ["<:angry:1413095198258630748>"] },
  { placeholder: "乖巧", replacements: ["<:guai_qiao:1413095057099067442>"] },
  { placeholder: "得意", replacements: ["<:ao_jiao:1413094971799502869>"] },
  { placeholder: "尴尬赞", replacements: ["<:ganga_zan:1425171040354701454>"] },
  { placeholder: "赞", replacements: ["<:good:1425170994917675139>"] },
  { placeholder: "吃瓜", replacements: ["<:chi_gua:1425170954052440074>"] },
  { placeholder: "偷笑", replacements: ["<:tou_xiao:1425170902370484304>"] },
  { placeholder: "无语", replacements: ["<:wu_yu:1425170859227742402>"] },
  { placeholder: "鬼脸", replacements: ["<:ghost_face:1425170793385562132>"] },
  { placeholder: "鄙视", replacements: ["<:bi_shi:1425170749072736329>"] },
  { placeholder: "思考", replacements: ["<:ping_jing:1425170646639312916>"] },
  { placeholder: "害羞", replacements: ["<:shy:1425170441739436032>"] },
  { placeholder: "疑惑", replacements: ["<:yi_huo:1496076192673959946>"] },
  { placeholder: "惊讶", replacements: ["<:jing_ya:1496076132527902720>"] },
  { placeholder: "比心", replacements: ["<:bi_xin:1496076069260754944>"] },
  { placeholder: "好奇", replacements: ["<:hao_qi:1496075480678269070>"] },
  { placeholder: "开心", replacements: ["<:kai_xin_default:1496138628055957677>"] },
  { placeholder: "抱抱", replacements: ["<:bao_bao:1496449582597410836>"] },
  { placeholder: "委屈", replacements: ["<:wei_qu_default:1496448731870924910>"] },
];

const NAME_TO_PLACEHOLDER: Record<string, string> = {};
const ID_TO_PLACEHOLDER: Record<string, string> = {};
const ALL_PLACEHOLDERS: Record<string, true> = {};
const PLACEHOLDER_TO_REGEX: Record<string, RegExp> = {};

for (const mapping of EMOJI_MAPPINGS) {
  ALL_PLACEHOLDERS[mapping.placeholder] = true;
  PLACEHOLDER_TO_REGEX[mapping.placeholder] = new RegExp(`<${mapping.placeholder}>`, "g");
  for (const replacement of mapping.replacements) {
    const match = /^<a?:([a-zA-Z0-9_+-]{1,32}):(\d{1,20})>$/.exec(replacement);
    if (!match) continue;
    const [, name, id] = match;
    if (name && !(name in NAME_TO_PLACEHOLDER)) NAME_TO_PLACEHOLDER[name] = mapping.placeholder;
    if (id) ID_TO_PLACEHOLDER[id] = mapping.placeholder;
  }
}

const BROKEN_CUSTOM_EMOJI_RE = /<a?:([a-zA-Z0-9_+-]{1,32}):([^<>:\s]{1,32})>/g;
const IMAGE_PLACEHOLDER_RE = /__EMOJI_([a-zA-Z0-9_+-]{1,32})__/g;
const DESC_EMOJI_RE = /\[表情[:：]\s*([^[\]\s]{1,32})\]/g;

const ANGLE_COLON_TOKEN_RE = /<:([^<>:\s]{1,12}):?>/g;
const ANGLE_BIAOQING_RE = /<表情(?:占位符)?(?:[:：]\s*|>\s*)([^<>[\]\s:：]{1,12})?\s*>?/g;
const ANGLE_NAME_TOKEN_RE = /<([A-Za-z0-9_]{2,32})>/g;
const SHORTCODE_RE = /(?<![A-Za-z0-9_/])(:[a-zA-Z0-9_+-]{2,32}:)(?![A-Za-z0-9_])/g;
const FULLWIDTH_COLON_SHORTCODE_RE =
  /(?<![A-Za-z0-9_/])(?:：([a-zA-Z0-9_+-]{2,32})[:：]|:([a-zA-Z0-9_+-]{2,32})：)(?![A-Za-z0-9_])/g;
const CJK_PLACEHOLDER_RE = /<([\u4e00-\u9fff][\u4e00-\u9fff0-9]{0,5})>/g;

// 与旧系统一致：只删图形 emoji，保留 CJK 标点、颜文字符号、箭头和几何图形。
const EMOJI_CHAR_CLASS =
  "\\u{1F000}-\\u{1FBFF}" +
  "\\u2600-\\u2604\\u2607-\\u265F\\u2670-\\u26FF" +
  "\\u2700-\\u2712\\u2714-\\u2716\\u2718-\\u2725\\u2728-\\u273E\\u2741-\\u2764" +
  "\\u2795-\\u2797\\u27A1" +
  "\\u2B1A\\u2B1B\\u2B50\\u2B55" +
  "\\u231A\\u231B\\u23E9-\\u23F3" +
  "\\u203C\\u2049\\u2139\\u24C2" +
  "\\u20E3\\uFE0F\\u200D";
const UNICODE_EMOJI_RE = new RegExp(`[${EMOJI_CHAR_CLASS}]`, "gu");
const KEYCAP_SEQUENCE_RE = /[0-9#*]\uFE0F?\u20E3/g;

const PROTECT_PATTERNS = [
  /```+[\s\S]*?(?:```+|$)/g,
  /``[^`\n]*``/g,
  /`[^`\n]*`/g,
  /<https?:\/\/[^>\s]+>/g,
  /https?:\/\/[^\s<>]+/g,
  /<t:\d+:[tTdDfFR]>/g,
];
const PROTECT_TOKEN = "\uE000{index}\uE001";
const DELETE_MARK = "\uE003";

const HTML_TAG_NAMES: Record<string, true> = {
  details: true, summary: true, br: true, hr: true, b: true, i: true, u: true, s: true,
  p: true, code: true, pre: true, sub: true, sup: true, span: true, div: true, img: true,
  a: true, ul: true, ol: true, li: true, table: true, tr: true, td: true, th: true,
  blockquote: true,
};

export type EmojiOverrides = Record<string, string[]>;

/** 节日表情的占位符/名字/id 索引；同名时节日包覆盖默认包。 */
interface OverrideLookup {
  placeholders: Map<string, true>;
  byName: Map<string, string>;
  byId: Map<string, string>;
}

function buildOverrideLookup(overrides?: EmojiOverrides): OverrideLookup | undefined {
  if (!overrides) return undefined;
  const placeholders = new Map<string, true>();
  const byName = new Map<string, string>();
  const byId = new Map<string, string>();

  for (const [placeholder, replacements] of Object.entries(overrides)) {
    placeholders.set(placeholder, true);
    for (const replacement of replacements) {
      const match = /^<a?:([a-zA-Z0-9_+-]{1,32}):(\d{1,20})>$/.exec(replacement);
      if (!match) continue;
      const [, name, id] = match;
      if (name && !byName.has(name)) byName.set(name, placeholder);
      if (id) byId.set(id, placeholder);
    }
  }
  return { placeholders, byName, byId };
}

function lookup(
  name: string,
  id: string | undefined,
  override: OverrideLookup | undefined,
): string | undefined {
  if (id && override?.byId.has(id)) return override.byId.get(id);
  if (override?.byName.has(name)) return override.byName.get(name);
  if (id && Object.hasOwn(ID_TO_PLACEHOLDER, id)) return ID_TO_PLACEHOLDER[id];
  return placeholderFor(name, override);
}

function token(name: string, id: string | undefined, override: OverrideLookup | undefined): string {
  return `<${lookup(name, id, override) ?? name}>`;
}

function placeholderFor(
  name: string,
  override: OverrideLookup | undefined,
): string | undefined {
  if (override?.byName.has(name)) return override.byName.get(name);
  return Object.hasOwn(NAME_TO_PLACEHOLDER, name) ? NAME_TO_PLACEHOLDER[name] : undefined;
}

function isPlaceholder(name: string, override: OverrideLookup | undefined): boolean {
  return override?.placeholders.has(name) === true || Object.hasOwn(ALL_PLACEHOLDERS, name);
}

/** 输入侧：Discord 自定义表情 → 中文占位符（未知名字保留 <name>）。 */
export function normalizeEmojisForModel(text: string, overrides?: EmojiOverrides): string {
  const override = buildOverrideLookup(overrides);
  let result = text.replace(BROKEN_CUSTOM_EMOJI_RE, (_match, name: string, id: string) =>
    token(name, /^\d+$/.test(id) ? id : undefined, override),
  );
  result = result.replace(DESC_EMOJI_RE, (_match, name: string) =>
    token(name, undefined, override),
  );
  result = result.replace(IMAGE_PLACEHOLDER_RE, (_match, name: string) =>
    token(name, undefined, override),
  );
  return result;
}

function protect(text: string): { text: string; protectedChunks: string[] } {
  const chunks: string[] = [];
  let result = text;
  for (const pattern of PROTECT_PATTERNS) {
    result = result.replace(pattern, (match) => {
      chunks.push(match);
      return PROTECT_TOKEN.replace("{index}", String(chunks.length - 1));
    });
  }
  return { text: result, protectedChunks: chunks };
}

function restore(text: string, chunks: string[]): string {
  let result = text;
  for (let index = 0; index < chunks.length; index += 1) {
    result = result.replace(PROTECT_TOKEN.replace("{index}", String(index)), chunks[index]!);
  }
  return result;
}

/**
 * 输出侧安全网（在 replaceEmojis 之前调用）：可识别变体收敛到白名单占位符，
 * 无法渲染的表情 token 与 Unicode emoji 删除，代码/URL/时间戳原样保留。
 */
export function sanitizeEmojisForDiscord(text: string, overrides?: EmojiOverrides): string {
  const { text: protectedText, protectedChunks } = protect(text);
  const override = buildOverrideLookup(overrides);
  let result = protectedText;

  result = result.replace(BROKEN_CUSTOM_EMOJI_RE, (_match, name: string, id: string) => {
    const placeholder = lookup(name, /^\d+$/.test(id) ? id : undefined, override);
    return placeholder ? `<${placeholder}>` : DELETE_MARK;
  });

  result = result.replace(ANGLE_COLON_TOKEN_RE, (_match, name: string) => {
    if (isPlaceholder(name, override)) return `<${name}>`;
    const placeholder = placeholderFor(name, override);
    return placeholder ? `<${placeholder}>` : DELETE_MARK;
  });

  result = result.replace(ANGLE_NAME_TOKEN_RE, (match, name: string) => {
    const placeholder = placeholderFor(name, override);
    if (placeholder) return `<${placeholder}>`;
    if (Object.hasOwn(HTML_TAG_NAMES, name.toLowerCase()) || result.includes(`</${name}>`)) return match;
    return DELETE_MARK;
  });

  result = result.replace(IMAGE_PLACEHOLDER_RE, (_match, name: string) => {
    const placeholder = placeholderFor(name, override);
    return placeholder ? `<${placeholder}>` : DELETE_MARK;
  });

  result = result.replace(ANGLE_BIAOQING_RE, (_match, name: string | undefined) => {
    if (!name) return DELETE_MARK;
    if (isPlaceholder(name, override)) return `<${name}>`;
    const placeholder = placeholderFor(name, override);
    return placeholder ? `<${placeholder}>` : name;
  });

  result = result.replace(DESC_EMOJI_RE, (_match, name: string) => {
    if (isPlaceholder(name, override)) return `<${name}>`;
    const placeholder = placeholderFor(name, override);
    return placeholder ? `<${placeholder}>` : DELETE_MARK;
  });

  result = result.replace(SHORTCODE_RE, (_match, code: string) => {
    const codeName = code.slice(1, -1);
    const placeholder = placeholderFor(codeName, override);
    return placeholder ? `<${placeholder}>` : DELETE_MARK;
  });

  result = result.replace(
    FULLWIDTH_COLON_SHORTCODE_RE,
    (match, nameA: string | undefined, nameB: string | undefined) => {
      const name = nameA ?? nameB ?? "";
      const placeholder = placeholderFor(name, override);
      if (placeholder) return `<${placeholder}>`;
      return name.includes("_") ? DELETE_MARK : match;
    },
  );

  result = result.replace(CJK_PLACEHOLDER_RE, (match, name: string) =>
    isPlaceholder(name, override) ? match : DELETE_MARK,
  );

  result = result.replace(KEYCAP_SEQUENCE_RE, DELETE_MARK);
  result = result.replace(UNICODE_EMOJI_RE, DELETE_MARK);

  result = result.replace(/(?:[ \t]*\uE003){2,}/g, DELETE_MARK);
  result = result.replace(/ \uE003 /g, " ");
  result = result.replace(/[ \t]?\uE003/g, "");

  return restore(result, protectedChunks);
}

function pickRandom(items: string[]): string | undefined {
  if (items.length === 0) return undefined;
  if (items.length === 1) return items[0];
  return items[Math.floor(Math.random() * items.length)];
}

/**
 * 把白名单占位符替换为 Discord 表情代码；同名占位符节日包优先，
 * 同一占位符有多个表情时每次随机抽一个。
 */
export function replaceEmojis(text: string, overrides?: EmojiOverrides): string {
  let result = text;
  const handled = new Set<string>();
  for (const [placeholder, replacements] of Object.entries(overrides ?? {})) {
    if (replacements.length === 0) continue;
    const escaped = placeholder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp("<" + escaped + ">", "g");
    result = result.replace(pattern, () => pickRandom(replacements) ?? "");
    handled.add(placeholder);
  }
  for (const mapping of EMOJI_MAPPINGS) {
    if (handled.has(mapping.placeholder)) continue;
    if (mapping.replacements.length === 0) continue;
    result = result.replace(
      PLACEHOLDER_TO_REGEX[mapping.placeholder]!,
      () => pickRandom(mapping.replacements) ?? "",
    );
  }
  return result;
}
