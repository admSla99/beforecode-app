// What the sessions of the agents in a clone used, summed from its usage log
// (ADR 0050 of admSla99/BeforeCode).
import { readFile } from "node:fs/promises";
import { join } from "node:path";

interface Model {
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  cost_usd: number;
}

interface Line {
  id?: string;
  role: string;
  plan?: string;
  reported: boolean;
  models?: Model[] | null;
}

/** What the sessions of one plan or one role used, at the list prices of the API. */
export interface UsageSum extends Model {
  /** The Short ID, "" for the sessions of no plan, or the role. */
  name: string;
  sessions: number;
  /** Those of them that said nothing of their usage, so that the sums are too low. */
  not_reported: number;
}

export interface Usage {
  /** The most expensive first. Without them when one plan was asked for. */
  plans?: UsageSum[];
  roles: UsageSum[];
  total: UsageSum;
  unreadable_lines: number;
}

function sum(name: string, lines: Line[]): UsageSum {
  const total: UsageSum = { name, sessions: lines.length, not_reported: lines.filter((line) => !line.reported).length, input: 0, cache_read: 0, cache_write: 0, output: 0, cost_usd: 0 };
  for (const model of lines.flatMap((line) => line.models ?? [])) for (const key of ["input", "cache_read", "cache_write", "output", "cost_usd"] as const) total[key] += model[key] ?? 0;
  return total;
}

const by = (lines: Line[], name: (line: Line) => string) => [...Map.groupBy(lines, name)].map(([one, of]) => sum(one, of)).sort((a, b) => b.cost_usd - a.cost_usd);

/** usageOf reads the log in the folder of the clone, for the plan with this Short ID, or with "" for all. */
export async function usageOf(folder: string, plan: string): Promise<Usage> {
  const text = await readFile(join(folder, "usage.jsonl"), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return "";
  });
  const lines = new Map<string, Line>();
  let unreadable = 0;
  for (const [i, one] of text.split("\n").filter((line) => line.trim()).entries()) {
    try {
      const line = JSON.parse(one) as Line;
      if (!line.role) throw new Error("no role");
      const id = line.id || `line ${i}`;
      if (!lines.has(id)) lines.set(id, line);
    } catch {
      unreadable++; // the app ended in the middle of it
    }
  }
  const wanted = [...lines.values()].filter((line) => !plan || line.plan === plan);
  return { ...(!plan && { plans: by(wanted, (line) => line.plan ?? "") }), roles: by(wanted, (line) => line.role), total: sum("total", wanted), unreadable_lines: unreadable };
}
