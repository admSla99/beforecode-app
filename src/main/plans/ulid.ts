// ULIDs (ADR 0002 section 1 and ADR 0023 of admSla99/BeforeCode).
import { randomBytes } from "node:crypto";

const digits = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** timeOf is the time of a ULID in ms. */
export const timeOf = (id: string) => [...id.slice(0, 10)].reduce((time, digit) => time * 32 + digits.indexOf(digit), 0);

/**
 * ids makes the ULIDs of one write, each after the one before and all after
 * newest, the newest Event of the plan ("" without one): Events count in the
 * order of their IDs, also when the clock of this computer runs behind.
 */
export function ids(now: number, newest = ""): () => string {
  const time = newest ? Math.max(now, timeOf(newest) + 1) : now;
  // The top bit stays free, so that counting up never overflows.
  let next = (BigInt(time) << 80n) | (BigInt(`0x${randomBytes(10).toString("hex")}`) >> 1n);
  return () => {
    let id = "";
    for (let rest = next, i = 0; i < 26; i++, rest >>= 5n) id = digits[Number(rest & 31n)] + id;
    next++;
    return id;
  };
}
