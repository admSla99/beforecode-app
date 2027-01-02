// The service worker of the page in the browser of a device (ADR 0136): without
// the app the page opens all the same, and says so itself. It keeps the files of
// the page, and nothing that the app answers.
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
