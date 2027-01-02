import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { errorText, useAction } from "@/lib/action";
import { inBrowserOfApple } from "@/lib/screen";
import type { Web } from "@/lib/web";
import type { Subscription } from "@shared/notification";
import { ErrorMessage } from "./ErrorMessage";

/** How long the service worker may take to be there, in ms. In a private tab it never is. */
export const patience = { ms: 5_000 };

const none = "This browser has no notifications.";
const blocked = "Notifications are blocked for this page. Allow them in the settings of this device, then open the page again.";
const install = "On an iPhone or iPad only the app has notifications. Press Share and Add to Home Screen, and turn them on there.";

/** Why this browser cannot have them, "" when it can. */
function obstacle(): string {
  if (inBrowserOfApple()) return install;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return none;
  return Notification.permission === "denied" ? blocked : "";
}

interface Ready {
  worker: ServiceWorkerRegistration;
  /** The subscription of this browser, which the app may not know. */
  mine: PushSubscription | null;
  key: string;
  on: boolean;
}

const base64 = (bytes: ArrayBuffer | null) => btoa(String.fromCharCode(...new Uint8Array(bytes ?? []))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function look(of: Web["notifications"]): Promise<Ready> {
  const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(none)), patience.ms));
  const worker = await Promise.race([navigator.serviceWorker.ready, late]);
  const mine = await worker.pushManager.getSubscription();
  return { worker, mine, ...(await of.state(mine?.endpoint ?? "")) };
}

/**
 * Notifications turns those of this device on and off. The browser asks for the
 * permission only after the press, and Safari only when nothing is waited for
 * between the two. So all that the press needs is read before.
 */
export function Notifications({ of }: { of: Web["notifications"] }) {
  const [why, setWhy] = useState(obstacle);
  const [ready, setReady] = useState<Ready | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    if (why) return;
    let gone = false;
    look(of).then((found) => gone || setReady(found), (e: unknown) => gone || setWhy(errorText(e)));
    return () => void (gone = true);
  }, [of, why]);

  async function turnOn({ worker, mine, key }: Ready) {
    if (mine && base64(mine.options.applicationServerKey) !== key) {
      await mine.unsubscribe(); // it is bound to a key that the app lost
      mine = null;
    }
    try {
      mine ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    } catch (e) {
      if (Notification.permission === "denied") return setWhy(blocked);
      throw new Error(`The browser did not turn them on: ${errorText(e)}`);
    }
    const { endpoint, keys } = mine.toJSON();
    const state = await of.on({ endpoint, ...keys } as unknown as Subscription);
    setReady({ worker, mine, key, on: state.on });
  }

  async function turnOff({ worker, mine, key }: Ready) {
    await of.off();
    await mine?.unsubscribe().catch(() => {}); // the app tells it nothing any more
    setReady({ worker, mine: null, key, on: false });
  }

  return (
    <section aria-label="Notifications" className="flex flex-col items-start gap-2 px-2.5 py-1 text-xs text-muted-foreground">
      <p>{why || (ready?.on ? "This device says when something waits for you, and when the First mate replied." : "Hear on this device when something waits for you, and when the First mate replied.")}</p>
      {!why && (
        <Button size="sm" disabled={busy || !ready} onClick={() => ready && void run(() => (ready.on ? turnOff(ready) : turnOn(ready)))}>
          {ready?.on ? "Turn off notifications" : "Turn on notifications"}
        </Button>
      )}
      {error && <ErrorMessage message={error} />}
    </section>
  );
}
