import type { FestivalDef } from "./types.ts";

function parseBoundary(value: string, label: string): number {
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw new Error(`${label} 不是合法时间: ${value}`);
  return time;
}

/** 模块加载时校验；写错配置直接让进程起不来，比运行期静默选错节日好。 */
export function validateFestivals(defs: FestivalDef[]): void {
  const festivalIds = new Set<string>();
  for (const def of defs) {
    if (festivalIds.has(def.id)) throw new Error(`节日 id 重复: ${def.id}`);
    festivalIds.add(def.id);

    const windowStart = parseBoundary(def.start, `${def.id}.start`);
    const windowEnd = parseBoundary(def.end, `${def.id}.end`);
    if (windowStart >= windowEnd) {
      throw new Error(`节日 ${def.id} 的时间窗必须 start < end`);
    }

    const phaseIds = new Set<string>();
    const phases = (def.phases ?? [])
      .map((phase) => ({
        phase,
        start: parseBoundary(phase.start, `${def.id} 阶段 ${phase.id}.start`),
        end: parseBoundary(phase.end, `${def.id} 阶段 ${phase.id}.end`),
      }))
      .sort((a, b) => a.start - b.start);

    for (let index = 0; index < phases.length; index += 1) {
      const entry = phases[index]!;
      const { phase } = entry;
      if (phaseIds.has(phase.id)) throw new Error(`节日 ${def.id} 的阶段 id 重复: ${phase.id}`);
      phaseIds.add(phase.id);

      if (entry.start >= entry.end) {
        throw new Error(`节日 ${def.id} 的阶段 ${phase.id} 必须 start < end`);
      }
      if (entry.start < windowStart || entry.end > windowEnd) {
        throw new Error(`节日 ${def.id} 的阶段 ${phase.id} 超出节日时间窗`);
      }
      const previous = phases[index - 1];
      if (previous && entry.start < previous.end) {
        throw new Error(`节日 ${def.id} 的阶段 ${previous.phase.id} 与 ${phase.id} 重叠`);
      }
    }

    const factionIds = new Set<string>();
    const itemIds = new Set<string>();
    for (const faction of def.factions ?? []) {
      if (factionIds.has(faction.id)) {
        throw new Error(`节日 ${def.id} 的阵营 id 重复: ${faction.id}`);
      }
      factionIds.add(faction.id);

      for (const item of faction.items) {
        if (itemIds.has(item.id)) {
          throw new Error(`节日 ${def.id} 的物品 id 重复: ${item.id}`);
        }
        itemIds.add(item.id);
        if (item.pointsRange) {
          const [min, max] = item.pointsRange;
          if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
            throw new Error(`节日 ${def.id} 的物品 ${item.id} pointsRange 非法`);
          }
        }
      }
    }
  }
}
