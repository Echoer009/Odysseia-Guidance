import type { FestivalDef } from "./types.ts";
import { christmas, halloween, midAutumn, springFestival } from "./templates/index.ts";
import { validateFestivals } from "./validate.ts";

export const FESTIVALS: FestivalDef[] = [
  christmas(2025),
  halloween(2025),
  midAutumn({ year: 2026, day: "2026-09-23" }),
  springFestival({ year: 2026, firstDay: "2026-02-17" }),
  christmas(2026),
  springFestival({ year: 2027, firstDay: "2027-02-06" }),
];

validateFestivals(FESTIVALS);
