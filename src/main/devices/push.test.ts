import { createPublicKey, verify } from "node:crypto";
import { expect, it, vi } from "vitest";
import { pushed, PushService } from "../../../test/push";
import { encrypt, isKey, isSubscription, newKey, Push } from "./push";

const notice = { title: "Question", body: "shop · bfc-1aaa", open: "#repository=shop", tag: "q" };
const google = "https://fcm.googleapis.com/fcm/send/secret-address";

it("encrypts as the example of RFC 8291", () => {
  const to = { endpoint: google, p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
  const body = encrypt("When I grow up, I want to be a watermelon", to, "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"));
  expect(body.toString("base64url")).toBe(
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
});

it.each([
  [google, true],
  ["https://jmt17.google.com/fcm/send/a", true],
  ["https://web.push.apple.com/a", true],
  ["https://updates.push.services.mozilla.com/wpush/v2/a", true],
  ["http://fcm.googleapis.com/a", false],
  ["https://fcm.googleapis.com:8443/a", false],
  ["https://ann:x@fcm.googleapis.com/a", false],
  ["https://fcm.googleapis.com.evil.example/a", false],
  ["https://evilpush.apple.com/a", false],
  ["https://evil.example/fcm.googleapis.com", false],
  ["https://127.0.0.1/a", false],
  ["https://192.168.1.1/a", false],
  ["https://[::1]/a", false],
  ["https://localhost/a", false],
  ["https://computer.example.ts.net/a", false],
  ["file:///etc/passwd", false],
  ["", false],
])("takes only the address of a push service: %s %s", async (endpoint, good) => {
  const { to } = pushed(endpoint);
  expect(isSubscription(to)).toBe(good);
  // Also one that came into the file in another way gets no request.
  const service = new PushService();
  await new Push(newKey(), service.request).send(to, notice);
  expect(service.asked.length).toBe(good ? 1 : 0);
});

it("takes no subscription with keys that are none", () => {
  const { to } = pushed(google);
  const off = Buffer.from(to.p256dh, "base64url");
  off[40] ^= 1; // no point of the curve any more
  for (const bad of [null, "x", {}, { ...to, auth: "AAAA" }, { ...to, p256dh: "AAAA" }, { ...to, p256dh: off.toString("base64url") }, { ...to, endpoint: 1 }]) expect(isSubscription(bad)).toBe(false);
});

it("signs for the service, says nothing of the developer, and follows no redirect", async () => {
  const [key, service, browser] = [newKey(), new PushService(), pushed(google)];
  const clock = { now: 1_800_000_000_000 };
  const push = new Push(key, service.request, () => clock.now);
  expect(isKey(JSON.parse(JSON.stringify(key)))).toBe(true);
  expect([isKey(null), isKey({ public: "x", private: {} })]).toEqual([false, false]);
  expect(await push.send(browser.to, notice)).toBe("sent");
  expect(service.told(browser)).toEqual([notice]);
  const { init } = service.asked[0];
  expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { "Content-Encoding": "aes128gcm", TTL: "86400" } });
  expect(Buffer.from(init.body).toString("latin1")).not.toContain("shop");

  const [, token, k] = /^vapid t=(\S+), k=(\S+)$/.exec(init.headers.Authorization!)!;
  const [head, claims, signature] = token.split(".");
  const point = Buffer.from(k, "base64url");
  const jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
  expect(k).toBe(key.public);
  expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
  expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({ aud: "https://fcm.googleapis.com", exp: 1_800_000_000 + 12 * 3600, sub: "https://github.com/admSla99/beforecode-app" });

  // Apple wants the same signature for an hour at least.
  clock.now += 3600_000;
  await push.send(browser.to, notice);
  clock.now += 6 * 3600_000;
  await push.send(browser.to, notice);
  const tokens = service.asked.map(({ init }) => init.headers.Authorization);
  expect([tokens[1] === tokens[0], tokens[2] === tokens[0]]).toEqual([true, false]);
});

it("says what became of it, and never the address", async () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  const service = new PushService();
  const push = new Push(newKey(), service.request);
  const sent = [];
  for (const status of [200, 201, 404, 410, 429, 503, 0, 302, 400, 403]) {
    service.status = status;
    sent.push(await push.send(pushed(google).to, notice));
  }
  expect(sent).toEqual(["sent", "sent", "gone", "gone", "again", "again", "again", "refused", "refused", "refused"]);
  expect(said).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(said.mock.calls)).not.toContain("secret-address");
  said.mockRestore();
});
