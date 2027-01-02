import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import type { Events } from "@shared/api";
import { tempDir, waitFor } from "../../../test/fake";
import { pushed, PushService } from "../../../test/push";
import type { Thing } from "../things";
import { Devices } from "./devices";
import { Notifier, steady } from "./notify";

// Issue #75, ADR 0137.
const [shop, web] = ["/home/ann/shop", "/home/ann/web"];
const question = (n: number, plan = "bfc-1aaa"): Thing => ({ key: `question ${n}`, kind: "Question", plan, card: true, brief: false });
const review: Thing = { key: "review 1", kind: "Plan to review", plan: "bfc-2bbb", card: false, brief: false };
const stopped: Thing = { key: "phase bfc-3ccc stopped", kind: "Plan waits for you", plan: "bfc-3ccc", card: false, brief: true };
const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(tries: number[] = []) {
  const folder = tempDir();
  const files = { devices: join(folder, "devices.json"), notifications: join(folder, "notifications.json") };
  const service = new PushService();
  const now = { clock: 1_000_000_000, things: { [shop]: [], [web]: [] } as Record<string, Thing[]>, watched: "", front: "", list: [shop, web], reads: 0 };
  const start = async () => {
    const devices = await Devices.read(files.devices);
    const notifier = new Notifier({
      file: files.notifications,
      devices: async () => devices,
      waiting: async (dir) => (now.reads++, [...now.things[dir]]),
      watched: (dir) => now.watched === dir,
      front: (device) => now.front === device,
      repositories: () => now.list,
      request: service.request,
      now: () => now.clock,
      tries,
    });
    onTestFinished(() => notifier.stop());
    return { devices, notifier };
  };
  let app = await start();
  /** phone is a paired device with a browser. */
  const phone = async (name = "phone") => {
    await app.devices.pair(app.devices.newCode().code, name, "ann@example.com");
    return { id: app.devices.list().at(-1)!.id, browser: pushed(`https://fcm.googleapis.com/fcm/send/${name}`) };
  };
  /** look has the app look at a repository, and waits for the end of that. */
  const look = async (dir = shop) => {
    app.notifier.hear("work", { repository: dir } as Events["work"]);
    await app.notifier.idle();
  };
  const rested = () => app.notifier.idle();
  const on = async (one: Awaited<ReturnType<typeof phone>>) => {
    await app.notifier.turnOn(one.id, one.browser.to);
    await rested();
  };
  const restart = async () => {
    await rested();
    await app.notifier.stop();
    app = await start();
  };
  const said = (one: Awaited<ReturnType<typeof phone>>) => service.told(one.browser).map(({ title, body, open }) => `${title} | ${body} | ${open}`);
  const reply = (id: number, kind = "answered", repository = shop) => app.notifier.hear("firstmate", { id, kind, repository } as Events["firstmate"]);
  return { rested, files, service, now, phone, look, on, restart, said, reply, app: () => app };
}

it("tells what is new, and not what waited before", async () => {
  const { rested, now, phone, on, look, said, service, app } = await open();
  const one = await phone();
  now.things[shop] = [question(1)];
  app().notifier.hear("work", { repository: shop } as Events["work"]);
  await rested(); // nobody turned it on: it does not even read
  expect(now.reads).toBe(0);
  await on(one);
  await look();
  expect(service.asked).toEqual([]);
  now.things[shop] = [question(1), question(2), question(3), review];
  now.things[web] = [question(4)];
  await look();
  await look(web);
  await look();
  expect(said(one)).toEqual(["Question | shop · bfc-1aaa | #repository=shop", "Plan to review | shop · bfc-2bbb | #repository=shop&plan=bfc-2bbb", "Question | web · bfc-1aaa | #repository=web"]);
});

it("does not tell what came while every device had it off", async () => {
  const { now, phone, on, look, service, app } = await open();
  const one = await phone();
  await on(one);
  await app().notifier.turnOff(one.id);
  now.things[shop] = [question(1)];
  await look();
  await on(one);
  await look();
  expect(service.asked).toEqual([]);
});

it("tells each thing once, also after a restart, and what came while the app was closed", async () => {
  const { now, phone, on, look, said, restart } = await open();
  const one = await phone();
  await on(one);
  now.things[shop] = [question(1)];
  await look();
  await restart();
  await look();
  expect(said(one)).toHaveLength(1);
  await restart();
  now.things[shop] = [question(1), review];
  await look();
  expect(said(one)).toHaveLength(2);
  // For a moment after a start a thing may seem to be gone.
  now.things[shop] = [question(1)];
  await look();
  now.things[shop] = [question(1), review];
  now.clock += steady;
  await look();
  expect(said(one)).toHaveLength(2);
  // A plan that comes back for another review is new.
  now.things[shop] = [];
  await look();
  now.clock += steady;
  await look();
  now.things[shop] = [review];
  await look();
  expect(said(one)).toHaveLength(3);
});

it("tells nothing of a repository that the developer has in front, also not later", async () => {
  const { now, phone, on, look, said } = await open();
  const one = await phone();
  await on(one);
  now.watched = shop;
  now.things[shop] = [question(1), stopped];
  now.things[web] = [question(2)];
  await look();
  await look(web);
  now.watched = "";
  now.clock += 2 * steady;
  await look();
  await look();
  expect(said(one)).toEqual(["Question | web · bfc-1aaa | #repository=web"]);
});

it("tells of a phase of a plan only when that lasts", async () => {
  const { now, phone, on, look, said } = await open();
  const one = await phone();
  await on(one);
  now.things[shop] = [stopped];
  await look();
  now.things[shop] = [];
  now.clock += steady;
  await look();
  now.things[shop] = [stopped];
  await look();
  expect(said(one)).toEqual([]);
  now.clock += steady;
  await look();
  expect(said(one)).toEqual(["Plan waits for you | shop · bfc-3ccc | #repository=shop&plan=bfc-3ccc"]);
});

it("tells the device that asked of a reply, when its page is not in front", async () => {
  const { rested, now, phone, on, said, reply, app } = await open();
  const [one, two] = [await phone("one"), await phone("two")];
  await on(one);
  await on(two);
  const ask = async (id: number, kind?: string) => {
    app().notifier.sent(one.id, id);
    reply(id, "started");
    reply(id, kind);
    await rested();
  };
  await ask(1);
  await ask(2, "failed");
  await ask(3, "stopped");
  reply(4); // from the window
  reply(1);
  now.front = one.id;
  await ask(5);
  now.front = two.id;
  now.watched = shop;
  await ask(6);
  await rested();
  expect([said(one), said(two)]).toEqual([["Reply of the First mate | shop | #repository=shop"], []]);
});

it("tells every device, but not one that was revoked or turned it off", async () => {
  const { rested, now, phone, on, look, said, app, service } = await open();
  const all = [await phone("one"), await phone("two"), await phone("three")];
  for (const one of all) await on(one);
  const { notifier, devices } = app();
  expect(await notifier.state(all[1].id, all[1].browser.to.endpoint)).toMatchObject({ on: true });
  expect(await notifier.state(all[1].id, "https://fcm.googleapis.com/other")).toMatchObject({ on: false });
  await devices.revoke(all[0].id);
  await notifier.turnOff(all[1].id);
  now.things[shop] = [question(1)];
  await look();
  expect(all.map((one) => said(one).length)).toEqual([0, 0, 1]);
  await devices.revoke(all[2].id);
  await expect(notifier.turnOn(all[2].id, { ...all[2].browser.to, endpoint: "https://192.168.1.1/" })).rejects.toThrow("does not know the push service");
  await on(all[2]); // it is revoked, and stays so
  now.things[shop] = [question(2)];
  app().notifier.hear("work", { repository: shop } as Events["work"]);
  await rested();
  expect(service.asked).toHaveLength(1);
});

it("forgets a subscription that the push service does not know", async () => {
  const { now, phone, on, look, service, files, app } = await open();
  const one = await phone();
  await on(one);
  service.status = 410;
  now.things[shop] = [question(1)];
  await look();
  await waitFor(() => !readFileSync(files.devices, "utf8").includes("fcm.googleapis.com"));
  expect(app().devices.has(one.id)).toBe(true); // it stays paired
  expect(await app().notifier.state(one.id, one.browser.to.endpoint)).toMatchObject({ on: false });
});

it("tries again what did not get through, unless the device went meanwhile", async () => {
  const { now, phone, on, look, service, app } = await open([60, 60]);
  const one = await phone();
  await on(one);
  service.status = 0;
  now.things[shop] = [question(1)];
  await look();
  await waitFor(() => service.asked.length === 3);
  await rest(150);
  expect(service.asked).toHaveLength(3);
  now.things[shop] = [question(2)];
  await look();
  const { length } = service.asked;
  await app().devices.revoke(one.id);
  await rest(150);
  expect(service.asked.length - length).toBeLessThanOrEqual(1);
});

it("keeps the key and the subscriptions beside the settings, and begins anew without the key", async () => {
  const { rested, now, phone, on, files, restart, service, app } = await open();
  const one = await phone();
  await on(one);
  const { key } = await app().notifier.state(one.id, one.browser.to.endpoint);
  await restart();
  expect(await app().notifier.state(one.id, one.browser.to.endpoint)).toEqual({ key, on: true });
  writeFileSync(files.notifications, "broken");
  await restart();
  const state = await app().notifier.state(one.id, one.browser.to.endpoint);
  expect([state.on, state.key === key]).toEqual([false, false]);
  now.things[shop] = [question(1)];
  app().notifier.hear("work", { repository: shop } as Events["work"]);
  await rested();
  expect(service.asked).toEqual([]);
});

it("looks by itself once a minute, at once after a change, and not at a repository that went", async () => {
  const { rested, now, phone, on, said, app, look } = await open();
  const one = await phone();
  await on(one);
  const { reads } = now;
  const sync = async (changed: boolean) => {
    app().notifier.hear("sync", { repository: shop, changed } as Events["sync"]);
    await rested();
    return now.reads - reads;
  };
  expect(await sync(false)).toBe(0);
  expect(await sync(true)).toBe(1);
  now.clock += 60_000;
  expect(await sync(false)).toBe(2);
  // Added again, what waits there is not new.
  now.list = [web];
  app().notifier.hear("repositories", { repository: shop, repositories: [web] });
  await rested();
  now.list = [shop, web];
  now.things[shop] = [question(1)];
  await look();
  expect(said(one)).toEqual([]);
});
