import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PlanDetail } from "../src/shared/types";

/** ofBfc is a plan without the action edit, which is of the app: bfc let an edit be judged by its command (ADR 0125). */
export const ofBfc = (plan: PlanDetail): PlanDetail => ({ ...plan, actions: plan.actions.filter((action) => action.name !== "edit") });

/**
 * recorded gives what bfc 0.12.0 of admSla99/BeforeCode answered, from
 * test/recorded/<name>.json. The app has to say the same of the same plans, so
 * a test that makes other plans than those has nothing to compare with. A
 * recording is only changed with a rule that is changed on purpose (ADR 0123).
 */
export function recorded(name: string): <T>(key: string) => T {
  const file = join(import.meta.dirname, "recorded", `${name}.json`);
  const answers = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  return <T>(key: string) => {
    if (!(key in answers)) throw new Error(`${file} has no ${JSON.stringify(key)}`);
    return answers[key] as T;
  };
}
