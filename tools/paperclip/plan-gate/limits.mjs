// How far Roots may go in the owner's Claude plan. The owner sets it in the usage panel, which writes plan-shares.json into the
// rules folder; agents can read that folder but not write to it. Whole percents:
// {"total": 95, "shares": {"roots": {"week": 85, "fiveHour": 75}}}
// Another use of the plan can get its own key under "shares". Only "roots" is read here.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILE = process.env.ROOTS_SHARES || fileURLToPath(new URL('../../plan-shares.json', import.meta.url));
// agents: their own use of the week. The rest is the owner's, and for runs that end a little late. total: everyone together.
// window: everyone's use of the 5-hour window; work under way can then end below 90%.
export const STANDARD = { agents: 0.85, total: 0.95, window: 0.75 };

export function readLimits(file = FILE) {
  if (!existsSync(file)) return { ...STANDARD, source: 'standard' };
  try {
    const { total, shares: { roots: { week, fiveHour } } } = JSON.parse(readFileSync(file, 'utf8'));
    const within = (value, least, most) => Number.isInteger(value) && value >= least && value <= most;
    if (within(week, 0, 95) && within(total, 50, 100) && within(fiveHour, 5, 95) && week <= total) {
      return { agents: week / 100, total: total / 100, window: fiveHour / 100, source: 'owner' };
    }
  } catch { /* half a file, or not what it should be */ }
  return { ...STANDARD, source: 'damaged' };
}
