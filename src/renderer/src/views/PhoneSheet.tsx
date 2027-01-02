import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText, useAction } from "@/lib/action";
import { ago } from "@/lib/threads";
import type { Calls } from "@shared/api";
import type { Device, Missing, PhoneState } from "@shared/phone";
import { ErrorMessage } from "./ErrorMessage";
import { QrCode } from "./QrCode";

type PhoneCalls = Pick<Calls, "PhoneAccess" | "TurnOnPhone" | "TurnOffPhone" | "NewDeviceCode" | "RevokeDevice" | "OpenURL" | "CopyText">;

interface Props {
  service: PhoneCalls;
  now: Date;
  onClose: () => void;
}

/** How often the sheet asks how it is: Tailscale tells nobody. */
export const askEvery = { ms: 3000 };

/** What is missing, and what the developer can do about it. */
const words: Record<Exclude<Missing, "">, string> = {
  install: "Tailscale is not installed on this computer. It connects the phone with it.",
  signin: "Tailscale is not connected on this computer. Start it and sign in.",
  https: "HTTPS is off in your tailnet. Turn it on in the settings of Tailscale.",
  permission: "Tailscale does not let you change what it serves. Allow it once in a terminal, then turn Phone access on again:",
  funnel: "This port is on the public internet, because Tailscale Funnel is on for it. So there is no code. Turn Funnel off for it, or turn Phone access off and on again with another port.",
  taken: "Something else has this port in Tailscale now. Turn Phone access off and on again with another port.",
  serve: "Tailscale does not serve the app.",
  server: "The app could not open its port on this computer.",
};
const links: Partial<Record<Missing, string>> = { install: "Get Tailscale", https: "Open the settings of Tailscale" };

/** left is the time until then, such as "4:05". */
export function left(until: number, now: number): string {
  const s = Math.max(0, Math.ceil((until - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * PhoneSheet is Phone access over the page: to turn it on and off, what is
 * missing for it, the code that pairs a phone, and the paired devices. Escape
 * closes it.
 */
export function PhoneSheet({ service, now, onClose }: Props) {
  const [state, setState] = useState<PhoneState | null>(null);
  const [failed, setFailed] = useState("");
  const [port, setPort] = useState("");
  const { busy, running, error, run } = useAction();
  const close = useRef<HTMLButtonElement>(null);
  const asked = useRef(0);

  const ask = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const next = await service.PhoneAccess();
      if (mine !== asked.current) return null; // a newer one says more
      setState(next);
      setFailed("");
      return next;
    } catch (e) {
      if (mine === asked.current) setFailed(errorText(e));
      return null;
    }
  }, [service]);

  useEffect(() => {
    void ask();
    const again = setInterval(() => void ask(), askEvery.ms);
    return () => clearInterval(again);
  }, [ask]);
  useEffect(() => close.current?.focus(), []);
  useEffect(() => {
    // Before a sheet below hears it.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [onClose]);

  const act = (action: () => Promise<unknown>) => {
    close.current?.focus(); // the button may go
    void run(async () => {
      try {
        await action();
      } finally {
        await ask();
      }
    });
  };

  function turnOn(e?: FormEvent) {
    e?.preventDefault();
    act(async () => {
      await service.TurnOnPhone(Number(port) || 0);
      const next = await service.PhoneAccess();
      if (next.on && !next.missing && !next.devices.length) await service.NewDeviceCode();
    });
  }

  const ready = state?.on && !state.missing;
  return (
    <aside role="dialog" aria-label="Phone access" className="crew-sheet fixed inset-y-0 right-0 z-30 flex w-96 max-w-full flex-col overflow-y-auto border-l bg-card shadow-float">
      <header className="flex items-start gap-3 px-5 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">Phone access</h2>
          <p role="status" className="text-xs text-muted-foreground">
            {!state ? "Asking Tailscale…" : ready ? "On" : state.on ? "On, but no device gets in" : "Off"}
          </p>
        </div>
        {state?.on && (
          <Button size="sm" disabled={busy} onClick={() => act(service.TurnOffPhone)}>
            Turn off
          </Button>
        )}
        <Button ref={close} size="icon" aria-label="Close" title="Close" onClick={onClose}>
          <svg width="10" height="10" viewBox="0 0 10 10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
          </svg>
        </Button>
      </header>
      <div className="flex flex-col gap-4 px-5 pb-5 wrap-anywhere">
        {(error || failed) && <ErrorMessage message={error || failed} />}
        {state && !state.on && <p>Use BeforeCode in the browser of your phone. A paired phone can do what you do here: talk to the First mate, approve plans and start work. It reaches the app through your tailnet only.</p>}
        {state?.missing && (
          <div role="group" aria-label="What is missing" className="flex flex-col items-start gap-2 rounded-lg bg-warning-background px-3 py-2">
            <p>{words[state.missing]}</p>
            {state.reason && <p className="text-xs">{state.reason}</p>}
            {state.command && (
              <>
                <code className="mono text-xs">{state.command}</code>
                <Button size="sm" onClick={() => void service.CopyText(state.command)}>
                  Copy
                </Button>
              </>
            )}
            {state.link && (
              <Button size="sm" onClick={() => void service.OpenURL(state.link)}>
                {links[state.missing] ?? "Open Tailscale"}
              </Button>
            )}
            {state.on && ["serve", "permission", "https", "server"].includes(state.missing) && (
              <Button size="sm" disabled={busy} onClick={() => turnOn()}>
                Try again
              </Button>
            )}
          </div>
        )}
        {state && !state.on && (
          <form className="flex items-end gap-2" onSubmit={turnOn}>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              Port in the tailnet
              <Input className="w-24 text-foreground" type="number" min={1} max={65535} placeholder={String(state.port)} value={port} onChange={(e) => setPort(e.target.value)} />
            </label>
            <Button type="submit" variant="default" disabled={busy || state.missing === "install" || state.missing === "signin"}>
              {running ? "Turning on…" : "Turn on"}
            </Button>
          </form>
        )}
        {ready && (state.code ? <Code code={state.code} onNew={() => act(service.NewDeviceCode)} /> : <Pairing busy={busy} onNew={() => act(service.NewDeviceCode)} />)}
        {ready && (
          <p className="text-xs text-muted-foreground">
            The address is <span className="mono">{state.origin}</span>. The phone needs Tailscale too, with the same tailnet.
          </p>
        )}
        {!!state?.devices.length && (
          <section aria-label="Paired devices">
            <h3 className="mb-1 font-semibold">Paired devices</h3>
            <ul>
              {state.devices.map((device) => (
                <Paired key={device.id} device={device} now={now} busy={busy} onRevoke={() => act(() => service.RevokeDevice(device.id))} />
              ))}
            </ul>
          </section>
        )}
      </div>
    </aside>
  );
}

function Pairing({ busy, onNew }: { busy: boolean; onNew: () => void }) {
  return (
    <Button variant="default" className="self-start" disabled={busy} onClick={onNew}>
      Pair a phone
    </Button>
  );
}

/** Code is the code that waits for a phone, until its time is over. */
function Code({ code, onNew }: { code: NonNullable<PhoneState["code"]>; onNew: () => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, []);
  if (now >= code.until) return <Pairing busy={false} onNew={onNew} />;
  return (
    <section aria-label="Pair a phone" className="flex flex-col gap-2">
      <p>Point the camera of the phone at this, and open the link.</p>
      <QrCode text={code.link} label="QR code that pairs a phone" />
      <p>
        Or type the code <strong className="mono">{`${code.code.slice(0, 4)}-${code.code.slice(4)}`}</strong> at the address below.
      </p>
      <p className="text-xs text-muted-foreground">It pairs one device, and works for {left(code.until, now)} more.</p>
    </section>
  );
}

/** Paired is a row of the list. Revoke asks nothing: the device can be paired again. */
function Paired({ device, now, busy, onRevoke }: { device: Device; now: Date; busy: boolean; onRevoke: () => void }) {
  return (
    <li className="flex items-center gap-2 py-1.5">
      <div className="min-w-0 flex-1">
        <p>{device.name}</p>
        <p className="text-xs text-muted-foreground">
          {device.login}, seen {ago(new Date(device.seenAt).toISOString(), now)}
        </p>
      </div>
      <Button size="sm" disabled={busy} aria-label={`Revoke ${device.name}`} onClick={onRevoke}>
        Revoke
      </Button>
    </li>
  );
}
