import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/fake";
import { codeTime, Devices, type Subscribed } from "./devices";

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

it("keeps where a device is told, one device for each browser, and the rest of a broken file", async () => {
  const { devices, file, read } = await open();
  const pair = async (name: string) => (await devices.pair(devices.newCode().code, name, ann), devices.list().at(-1)!.id);
  const [one, two] = [await pair("one"), await pair("two")];
  const to = (endpoint: string, key = "k"): Subscribed => ({ endpoint, p256dh: "p", auth: "a", key });
  await devices.subscribe(one, to("A"));
  await devices.subscribe(two, to("B"));
  await devices.subscribe(two, to("A")); // the same browser, paired again
  expect((await read()).subscriptions("k")).toEqual([{ device: two, to: to("A") }]);
  expect(devices.subscriptions("other key")).toEqual([]);
  expect(JSON.stringify(devices.list())).not.toContain("endpoint");
  await devices.forget("A");
  expect((await read()).subscriptions("k")).toEqual([]);
  await devices.subscribe(one, to("A"));
  await devices.subscribe(one, null);
  await devices.subscribe("nobody", to("A"));
  expect(devices.subscriptions("k")).toEqual([]);
  writeFileSync(file, JSON.stringify((JSON.parse(readFileSync(file, "utf8")) as object[]).map((device) => ({ ...device, push: { endpoint: 1 } }))));
  const later = await read();
  expect([later.list().length, later.subscriptions("k")]).toEqual([2, []]);
});
