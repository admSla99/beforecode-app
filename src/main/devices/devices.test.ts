import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/fake";
import { codeTime, Devices } from "./devices";

const ann = "ann@example.com";

async function open() {
  const file = join(tempDir(), "BeforeCode", "devices.json");
  const clock = { now: 1_000_000 };
  const read = () => Devices.read(file, () => clock.now);
  return { file, clock, read, devices: await read() };
}

it("pairs one device with a code, and once", async () => {
  const { devices } = await open();
  expect(await devices.pair("", "Phone", ann)).toBeNull(); // no code yet
  const { code } = devices.newCode();
  expect(code).toMatch(/^[A-Z2-9]{8}$/);
  const [one, two] = await Promise.all([devices.pair(code, "Phone", ann), devices.pair(code, "Other", ann)]);
  expect(one).toMatch(/^[\w-]{43}$/);
  expect(two).toBeNull();
  expect(devices.list()).toMatchObject([{ name: "Phone", login: ann }]);
});

it("takes the code as people type it", async () => {
  const { devices } = await open();
  const { code } = devices.newCode();
  expect(await devices.pair(` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `, "Phone", ann)).not.toBeNull();
});

it("ends a code after 5 minutes, and with the next one", async () => {
  const { devices, clock } = await open();
  const first = devices.newCode();
  const { code, until } = devices.newCode();
  expect(until).toBe(clock.now + 5 * 60_000);
  expect(await devices.pair(first.code, "Phone", ann)).toBeNull();
  clock.now += codeTime;
  expect(await devices.pair(code, "Phone", ann)).toBeNull();
  const next = devices.newCode().code;
  clock.now += codeTime - 1;
  expect(await devices.pair(next, "Phone", ann)).not.toBeNull();
});

it.each([[4, true], [5, false]])("after %i wrong tries the code works: %s", async (wrong, works) => {
  const { devices } = await open();
  const { code } = devices.newCode();
  for (let i = 0; i < wrong; i++) expect(await devices.pair("WRONG", "Phone", ann)).toBeNull();
  expect((await devices.pair(code, "Phone", ann)) !== null).toBe(works);
});

it("keeps a hash, and knows the device after a restart, for its login only", async () => {
  const { devices, file, read, clock } = await open();
  const { code } = devices.newCode();
  const secret = (await devices.pair(code, " My\nphone ", ann))!;
  const text = readFileSync(file, "utf8");
  expect(text).not.toContain(secret);
  expect(text).not.toContain(code);
  const again = await read();
  clock.now += 5;
  expect(again.known(secret, ann)).toMatchObject({ name: "My phone", seenAt: clock.now });
  expect(again.known(secret, "ben@example.com")).toBeNull();
  expect(again.known("", ann)).toBeNull();
  expect(JSON.stringify(again.list())).not.toContain("hash");
});

it("writes when a device was seen, at most once a minute", async () => {
  const { devices, read, clock } = await open();
  const secret = (await devices.pair(devices.newCode().code, "Phone", ann))!;
  const seen = async () => (await devices.idle(), (await read()).list()[0].seenAt);
  const paired = clock.now;
  clock.now += 59_999;
  devices.known(secret, ann);
  expect(await seen()).toBe(paired);
  clock.now += 1;
  devices.known(secret, ann);
  expect(await seen()).toBe(clock.now);
});

it("does not know a revoked device, also after a restart", async () => {
  const { devices, read } = await open();
  const secret = (await devices.pair(devices.newCode().code, "Phone", ann))!;
  const revoked = devices.revoke(devices.list()[0].id);
  expect(devices.known(secret, ann)).toBeNull(); // before the file is written
  await revoked;
  expect((await read()).list()).toEqual([]);
});

it("has no device from a file that is broken", async () => {
  const { devices, file, read } = await open();
  await devices.pair(devices.newCode().code, "Phone", ann);
  for (const text of ["{", "{}", "[null, 1, {}]", '[{"id":"1","name":"x","login":"ann@example.com","hash":"","pairedAt":1,"seenAt":1}]']) {
    writeFileSync(file, text);
    expect((await read()).list()).toEqual([]);
  }
});
