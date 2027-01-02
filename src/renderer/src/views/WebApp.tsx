import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { App } from "@/App";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Offline, useAction } from "@/lib/action";
import { followKeyboard, inBrowserOfApple } from "@/lib/screen";
import type { Web } from "@/lib/web";
import { targetOf, type Target } from "@shared/notification";
import { ErrorMessage } from "./ErrorMessage";
import { Start } from "./Start";

/** deviceName is what this device is called until the developer says something else. */
export function deviceName(agent: string): string {
  const known: [RegExp, string][] = [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android phone"], [/Macintosh/, "Mac"], [/Windows/, "Windows computer"], [/Linux/, "Linux computer"]];
  return known.find(([of]) => of.test(agent))?.[1] ?? "Device";
}

/** takeLink takes the code, or what a notification is about, out of the address, so that it is not in the history. It is behind the #, which no server gets. */
function takeLink(): { code: string; target: Target | null } {
  const { hash } = location;
  if (hash) history.replaceState(null, "", location.pathname);
  return { code: new URLSearchParams(hash.slice(1)).get("code") ?? "", target: targetOf(hash) };
}

/** Pair asks for the code that BeforeCode shows on the computer. */
function Pair({ code: first, computer, onPair }: { code: string; computer: string; onPair: (code: string, name: string) => Promise<void> }) {
  const [code, setCode] = useState(first);
  const [name, setName] = useState(() => deviceName(navigator.userAgent));
  const { busy, error, run } = useAction();

  function submit(e: FormEvent) {
    e.preventDefault();
    if (code.trim() && name.trim() && !busy) void run(() => onPair(code, name));
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <Start title="Pair this device">
        <p>It can then do in BeforeCode{computer && <> on <b>{computer}</b></>} what you do on the computer: talk to the First mate, approve plans and start work.</p>
        {inBrowserOfApple() && <p className="mt-3">To have it as an app, add this page to the home screen first, and type the code in the app. Pairing here does not pair the app.</p>}
        <form className="mx-auto mt-5 flex max-w-64 flex-col gap-3 text-left text-foreground" onSubmit={submit}>
          <label className="flex flex-col gap-1">
            Code from the computer
            <Input className="mono" value={code} onChange={(e) => setCode(e.target.value)} autoFocus={!first} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
          </label>
          <label className="flex flex-col gap-1">
            Name of this device
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="off" />
          </label>
          {error && <ErrorMessage message={error} />}
          <Button type="submit" variant="default" disabled={busy || !code.trim() || !name.trim()}>
            Pair
          </Button>
        </form>
      </Start>
    </main>
  );
}

/** typed says whether a field of the page has something in it, also one that is not on the screen now. */
const typed = () => [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].some((field) => field.value.trim() !== "");

/** Old loads the page again, unless that takes away what was typed or did not help before. Then the developer does. */
function Old({ web }: { web: Web }) {
  const [why] = useState(() => {
    if (web.unsaved() || typed()) return "BeforeCode was updated. Copy what you typed here before you load the new page.";
    return web.loaded() ? "This page is older than BeforeCode." : "";
  });
  useEffect(() => {
    if (!why) web.loadAgain();
  }, [web, why]);
  if (!why) return "BeforeCode was updated. Loading the new page…";
  return (
    <>
      {why}{" "}
      <Button size="sm" onClick={web.loadAgain}>
        Load again
      </Button>
    </>
  );
}

/**
 * WebApp is the page in the browser of a device: to pair it, and then the
 * window. Without a connection the window stays as it was, with all that was
 * typed, and what writes is disabled. So it is when the page is too old.
 */
export function WebApp({ web }: { web: Web }) {
  const link = useSyncExternalStore(web.subscribe, web.getState);
  const [{ code, target }] = useState(takeLink);
  useEffect(() => void (target && web.want(target)), [web, target]);
  useEffect(() => web.start(), [web]);
  useEffect(followKeyboard, []);

  if (link === "pair") return <Pair code={code} computer={web.computer} onPair={web.pair} />;
  return (
    <Offline.Provider value={link === "lost" || link === "old"}>
      <p role="status" className="bg-warning-background px-3 py-1.5 text-center text-sm text-warning empty:hidden">
        {link === "lost" && "No connection to BeforeCode. Trying again…"}
        {link === "old" && <Old web={web} />}
      </p>
      {web.opened() ? <App web={web} /> : link === "starting" && <p className="m-auto text-muted-foreground">Connecting…</p>}
      {!web.opened() && link === "lost" && (
        <main className="flex min-h-0 flex-1 flex-col">
          <Start title={web.computer || "BeforeCode"}>
            <p>This computer does not answer. It has to be on, with BeforeCode running, and Tailscale has to be connected there and on this device.</p>
          </Start>
        </main>
      )}
    </Offline.Provider>
  );
}
