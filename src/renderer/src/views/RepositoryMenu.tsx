import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useAction } from "@/lib/action";
import { syncText } from "@/lib/sync";
import { cn } from "@/lib/utils";
import type { SyncResult } from "@shared/types";
import { ErrorMessage } from "./ErrorMessage";

interface Props {
  /** The folder of the repository on the screen. */
  repository: string;
  /** What it is called in the list. */
  name: string;
  /** Whether nobody else has an active plan or a Claim. */
  alone: boolean;
  lastSync: SyncResult | null;
  now: Date;
  /** What a removal is asked about first, "" when nothing works there. */
  ask: string;
  /** Takes the repository out of the list. Without it, and the three below, they are not offered: a device may not. */
  onRemove?: () => Promise<void>;
  onChoose?: () => Promise<void>;
  /** Shows Phone access. */
  onPhone?: () => Promise<void>;
  onSync: () => Promise<void>;
  /** Ends the app; closing the window leaves it in the tray. */
  onQuit?: () => Promise<void>;
}

/** nameOf is the last folder of a path of any system. */
export const nameOf = (dir: string) => dir.split(/[\\/]/).filter(Boolean).at(-1) ?? dir;

/** namesOf is what each folder is called in the list: two with the same name have the folder above it too. */
export function namesOf(dirs: readonly string[]): string[] {
  return dirs.map((dir) => (dirs.filter((other) => nameOf(other) === nameOf(dir)).length > 1 ? dir.split(/[\\/]/).filter(Boolean).slice(-2).join("/") : nameOf(dir)));
}

const row = "flex phone:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-accent disabled:opacity-50";

/**
 * RepositoryMenu is the name of the repository on the screen with what belongs
 * to it: its folder, the sync, its removal from the list, another one, Phone access and Quit.
 * A failed sync shows as a word beside the name, its reason in the menu.
 */
export function RepositoryMenu({ repository, name, alone, lastSync, now, ask, onRemove, onChoose, onPhone, onSync, onQuit }: Props) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { busy, error, run } = useAction();
  const failed = lastSync !== null && !lastSync.ok;

  function close(focus: boolean) {
    setOpen(false);
    setAsking(false);
    if (focus) button.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => e.target instanceof Node && !root.current?.contains(e.target) && close(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  /** choice is a row that does something; the menu stays when that fails. */
  const choice = (key: string, action: () => Promise<void>, children: ReactNode) => (
    <button
      key={key}
      type="button"
      className={row}
      disabled={busy}
      onClick={() =>
        void run(async () => {
          await action();
          close(true);
        })
      }
    >
      {children}
    </button>
  );

  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        close(true);
      }}
    >
      <button ref={button} type="button" className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 phone:min-h-11 text-left hover:bg-accent" aria-expanded={open} onClick={() => (open ? close(false) : setOpen(true))}>
        <span className="truncate font-semibold">{name}</span>{" "}
        <svg className="shrink-0 text-muted-foreground" width="9" height="9" viewBox="0 0 9 9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M1.5 3l3 3 3-3" />
        </svg>
        {failed && <span className="ml-auto shrink-0 text-xs text-warning">Not synced</span>}
      </button>
      {open && (
        <div role="group" aria-label="Repository" className="absolute top-full left-0 z-10 mt-1 w-72 rounded-xl border bg-card p-1.5 shadow-float">
          <p className="px-2.5 pt-1 text-xs wrap-anywhere text-muted-foreground">{repository}</p>
          <div className="flex items-start gap-2 px-2.5 py-1 text-xs text-muted-foreground">
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p role="status" className={cn("first-letter:uppercase", failed && "text-warning")}>
                {syncText(lastSync, now) || "syncing…"}
              </p>
              {alone && <p>Working alone</p>}
            </div>
            <Button size="sm" disabled={busy} onClick={() => void run(onSync)}>
              Sync now
            </Button>
          </div>
          {onChoose && <hr className="mx-2.5 my-1.5" />}
          {onChoose && choice("open", onChoose, "Add repository…")}
          {!onRemove ? null : asking ? (
            <div role="alertdialog" aria-label="Remove from the list" className="px-2.5 py-1.5">
              <p className="mb-2 text-xs">{ask}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="default" autoFocus disabled={busy} onClick={() => void run(onRemove)}>
                  Remove
                </Button>
                <Button size="sm" onClick={() => close(true)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : ask ? (
            <button type="button" className={row} disabled={busy} onClick={() => setAsking(true)}>
              Remove from the list
            </button>
          ) : (
            choice("remove", onRemove, "Remove from the list")
          )}
          {error && <ErrorMessage message={error} className="m-1 text-xs" />}
          {onPhone && <hr className="mx-2.5 my-1.5" />}
          {onPhone && choice("phone", onPhone, "Phone access…")}
          {onQuit && <hr className="mx-2.5 my-1.5" />}
          {onQuit && choice("quit", onQuit, "Quit BeforeCode")}
        </div>
      )}
    </div>
  );
}
