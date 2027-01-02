import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { App } from "@/App";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Offline, useAction } from "@/lib/action";
import { followKeyboard } from "@/lib/screen";
import type { Web } from "@/lib/web";
import { ErrorMessage } from "./ErrorMessage";
import { Start } from "./Start";

/** deviceName is what this device is called until the developer says something else. */
export function deviceName(agent: string): string {
  const known: [RegExp, string][] = [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android phone"], [/Macintosh/, "Mac"], [/Windows/, "Windows computer"], [/Linux/, "Linux computer"]];
  return known.find(([of]) => of.test(agent))?.[1] ?? "Device";
}

/** takeCode takes the code out of the address, so that it is not in the history. It is behind the #, which no server gets. */
function takeCode(): string {
  const code = new URLSearchParams(location.hash.slice(1)).get("code") ?? "";
  if (location.hash) history.replaceState(null, "", location.pathname);
  return code;
}

/** Pair asks for the code that BeforeCode shows on the computer. */
function Pair({ code: first, onPair }: { code: string; onPair: (code: string, name: string) => Promise<void> }) {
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
        <p>It can then do in BeforeCode what you do on the computer: talk to the First mate, approve plans and start work.</p>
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

/**
 * WebApp is the page in the browser of a device: to pair it, and then the
 * window. Without a connection the window stays as it was, with all that was
 * typed, and what writes is disabled.
 */
export function WebApp({ web }: { web: Web }) {
  const link = useSyncExternalStore(web.subscribe, web.getState);
  const [code] = useState(takeCode);
  useEffect(() => web.start(), [web]);
  useEffect(followKeyboard, []);

  if (link === "pair") return <Pair code={code} onPair={web.pair} />;
  return (
    <Offline.Provider value={link === "lost"}>
      <p role="status" className="bg-warning-background px-3 py-1.5 text-center text-sm text-warning empty:hidden">
        {link === "lost" && "No connection to BeforeCode. Trying again…"}
      </p>
      {web.opened() ? <App web={web} /> : link === "starting" && <p className="m-auto text-muted-foreground">Connecting…</p>}
    </Offline.Provider>
  );
}
