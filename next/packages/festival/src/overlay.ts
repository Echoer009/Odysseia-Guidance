import type {
  FestivalDef,
  FestivalFaction,
  FestivalPhase,
  PersonaOverlay,
} from "./types.ts";

export function mergeOverlay(
  ...overlays: (PersonaOverlay | undefined)[]
): PersonaOverlay | undefined {
  let outfit: string | undefined;
  let atmosphere: string | undefined;
  let knowledge: string | undefined;
  const rules: string[] = [];

  for (const overlay of overlays) {
    if (!overlay) continue;
    if (overlay.outfit !== undefined) outfit = overlay.outfit;
    if (overlay.atmosphere !== undefined) atmosphere = overlay.atmosphere;
    if (overlay.knowledge !== undefined) knowledge = overlay.knowledge;
    rules.push(...(overlay.rules ?? []));
  }

  if (
    outfit === undefined &&
    atmosphere === undefined &&
    knowledge === undefined &&
    rules.length === 0
  ) {
    return undefined;
  }

  const merged: PersonaOverlay = {};
  if (outfit !== undefined) merged.outfit = outfit;
  if (atmosphere !== undefined) merged.atmosphere = atmosphere;
  if (knowledge !== undefined) merged.knowledge = knowledge;
  if (rules.length > 0) merged.rules = rules;
  return merged;
}

/** 同名占位符后者覆盖前者，节日 < 阶段 < 阵营。 */
export function mergeEmoji(
  ...maps: (Record<string, string[]> | undefined)[]
): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  for (const map of maps) {
    if (!map) continue;
    for (const [placeholder, replacements] of Object.entries(map)) {
      merged[placeholder] = replacements;
    }
  }
  return merged;
}

function attribute(name: string, value: string | undefined): string[] {
  return value === undefined ? [] : [`${name}="${value}"`];
}

/** 拼成人设之后的 <festival> 段落；只输出三层合并后的差异。 */
export function renderPromptBlock(
  def: FestivalDef,
  phase?: FestivalPhase,
  faction?: FestivalFaction,
): string {
  const overlay = mergeOverlay(def.overlay, phase?.overlay, faction?.overlay);
  const attributes = [
    ...attribute("name", def.name),
    ...attribute("phase", phase?.name),
    ...attribute("faction", faction?.name),
  ];
  const lines = [
    `<festival ${attributes.join(" ")}>`,
    "以下是节日期间的补充设定，不改变你的核心身份。",
  ];

  if (overlay?.outfit) lines.push(`装扮: ${overlay.outfit}`);
  if (overlay?.atmosphere) lines.push(`氛围: ${overlay.atmosphere}`);
  if (overlay?.knowledge) lines.push(`背景知识:\n${overlay.knowledge}`);
  if (overlay?.rules && overlay.rules.length > 0) {
    lines.push("需要额外遵守的规则:");
    for (const rule of overlay.rules) lines.push(`- ${rule}`);
  }
  lines.push("</festival>");
  return lines.join("\n");
}
