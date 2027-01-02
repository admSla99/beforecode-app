// The service worker of the page in the browser of a device (ADR 0136): without
// the app the page opens all the same, and says so itself. It keeps the files of
// the page, and nothing that the app answers. It also shows the notifications of
// the app (ADR 0137).
declare const self: ServiceWorkerGlobalScope & {
  /** The app puts this before the script: which page it has now, and its files. So the script is another one after each update. */
  page: { id: string; files: string[] };
};

const { id, files } = self.page;
/** How long the app may take to give the page, in ms. Without Tailscale on the phone nothing refuses the request. */
const patience = 4_000;

const isPage = (response: Response) => response.ok && response.headers.has("BeforeCode-Page");

/** keep takes the whole page, or nothing of it. */
async function keep(): Promise<void> {
  const page = await fetch("/", { cache: "no-store" });
  if (page.headers.get("BeforeCode-Page") !== id) throw new Error("the page is another one by now");
  const cache = await caches.open(id);
  await cache.addAll(files);
  await cache.put("/", page);
}

async function dropOthers(): Promise<void> {
  for (const name of await caches.keys()) if (name !== id) await caches.delete(name);
}

/** open is the page of the app, or the kept one when the app does not give it. */
async function open(url: string): Promise<Response> {
  const kept = await caches.match("/");
  if (!kept) return fetch(url);
  // Ended, a request that waits does not take the place of the next ones.
  const response = await fetch(url, { signal: AbortSignal.timeout(patience) }).catch(() => null);
  return response && isPage(response) ? response : kept;
}

/** show shows a notification, always: a browser takes the permission away from a page that shows none. */
function show(data: PushMessageData | null): Promise<void> {
  let said: { title?: string; body?: string; open?: string; tag?: string } = {};
  try {
    said = data?.json() ?? said;
  } catch {
    // not one of this app
  }
  const { title = "Something waits for you", body = "", open = "", tag = "beforecode" } = said;
  // One in the place of another makes itself heard too. TypeScript does not know renotify.
  return self.registration.showNotification(title, { body, tag, data: open, icon: "/icons/192.png", renotify: true } as NotificationOptions);
}

/** follow opens what a notification is about in the page that is there, which keeps what was typed in it, or in a new one. */
async function follow(open: string): Promise<void> {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const page = pages.find((one) => one.focused) ?? pages[0];
  // One that is not there any more refuses the focus.
  const shown = await page?.focus().catch(() => null);
  if (shown) shown.postMessage({ open });
  else await self.clients.openWindow(`/${open}`);
}

self.addEventListener("push", (event) => event.waitUntil(show(event.data)));
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(follow(String(event.notification.data ?? "")));
});
self.addEventListener("install", (event) => event.waitUntil(keep().then(() => self.skipWaiting())));
self.addEventListener("activate", (event) => event.waitUntil(dropOthers().then(() => self.clients.claim())));
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (origin !== self.location.origin || request.method !== "GET") return;
  if (request.mode === "navigate" && pathname === "/") event.respondWith(open(request.url));
  // The name of an asset changes with what is in it.
  else if (pathname.startsWith("/assets/")) event.respondWith(caches.match(request.url).then((kept) => kept ?? fetch(request)));
});
