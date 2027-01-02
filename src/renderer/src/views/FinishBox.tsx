import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAction } from "@/lib/action";
import { ErrorMessage } from "./ErrorMessage";

/**
 * ReasonForm takes a reason of the developer and a press. Without a reason
 * nothing happens.
 */
export function ReasonForm({ label, button, busy, onReason }: { label: string; button: string; busy: boolean; onReason: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <form
      className="flex gap-1.5 phone:flex-wrap"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (reason.trim()) onReason(reason.trim());
      }}
    >
      <Input className="phone:basis-full" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={label} aria-label={label} disabled={busy} />
      <Button type="submit" disabled={busy || !reason.trim()}>
        {button}
      </Button>
    </form>
  );
}

/** needsCheck says that a plan was not done because a required plan check is missing: a reason of the developer takes its place. */
const needsCheck = (error: string) => error.includes("needs a passing plan check");

/** Refusal is why a plan was not marked done, and what is left to do about it. */
export function Refusal({ error, busy, onDone }: { error: string; busy: boolean; onDone: (reason: string) => void }) {
  return (
    <>
      <ErrorMessage message={error} className="border p-2 text-xs whitespace-pre-wrap" />
      {needsCheck(error) && <ReasonForm label="Why it needs no check" button="Done without it" busy={busy} onReason={onDone} />}
    </>
  );
}

/** FinishBox marks a plan done: the first press asks once more, because done is final. */
export function FinishBox({ onDone }: { onDone: (reason: string) => Promise<void> }) {
  const [asked, setAsked] = useState(false);
  const { busy, error, run } = useAction();
  if (!asked) {
    return (
      <Button size="sm" onClick={() => setAsked(true)}>
        Mark as done
      </Button>
    );
  }
  return (
    <div role="group" aria-label="Mark as done" className="flex w-full max-w-xl flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1">Mark this plan as done for good?</span>
        <Button size="sm" variant="default" disabled={busy} onClick={() => void run(() => onDone(""))}>
          Done
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsked(false)}>
          Not now
        </Button>
      </div>
      {error && <Refusal error={error} busy={busy} onDone={(reason) => void run(() => onDone(reason))} />}
    </div>
  );
}
