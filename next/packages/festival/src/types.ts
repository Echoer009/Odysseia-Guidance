export interface PersonaOverlay {
  outfit?: string;
  atmosphere?: string;
  rules?: string[];
  knowledge?: string;
}

export interface FestivalPhase {
  id: string;
  name: string;
  start: string;
  end: string;
  overlay?: PersonaOverlay;
  emoji?: Record<string, string[]>;
}

export interface FactionItem {
  id: string;
  name: string;
  description: string;
  price: number;
  points: number;
  tier: "beginner" | "intermediate" | "advanced" | "gacha";
  /** gacha 档的随机积分区间；存在时 contribute 按区间取整。 */
  pointsRange?: [number, number];
}

export interface FestivalFaction {
  id: string;
  name: string;
  description: string;
  icon?: string;
  thumbnailUrl?: string;
  overlay: PersonaOverlay;
  emoji?: Record<string, string[]>;
  items: FactionItem[];
  responseImages?: { feeding?: string; confession?: string };
}

export interface FestivalDef {
  id: string;
  name: string;
  description: string;
  /** 带 +08:00 的 ISO，[start, end) */
  start: string;
  end: string;
  theme: { color: number; footer?: string; thumbnailUrl?: string };
  overlay?: PersonaOverlay;
  phases?: FestivalPhase[];
  factions?: FestivalFaction[];
  emoji?: Record<string, string[]>;
  activities?: { id: string; name: string; description: string; command?: string }[];
  responseImages?: { feeding?: string; confession?: string };
  /** 结算后胜者人设继续生效的天数；没有阵营的节日不需要。 */
  winnerShowcase?: { days: number };
}
