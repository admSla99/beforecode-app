import { useMemo, type MouseEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAction } from "@/lib/action";
import { render } from "@/lib/markdown";
import { ago } from "@/lib/threads";
import { nameOf } from "@/lib/work";
import type { Person, PlanCheck, PlanChecks as Checks, PullCheck } from "@shared/types";
import { ErrorMessage } from "./ErrorMessage";

interface Shared {
  viewer: Person;
  now: Date;
  openURL: (url: string) => void;
  onCheck: (pr: number) => Promise<void>;
}

/** PlanChecks has the newest plan check of each pull request of the plan, and starts one where a valid one is missing (ADR 0126). Findings are accepted in the conversation. */
export function PlanChecks({ checks, ...shared }: { checks: Checks } & Shared) {
  if (!checks.pulls.length && !checks.unread) return null;
  return (
    <section aria-label="Plan checks" className="mx-7 phone:mx-4 mt-4 rounded-2xl border px-4 py-2.5">
      <h3 className="font-medium">Plan checks</h3>
      {checks.unread && <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">The pull requests could not be read: {checks.unread}</p>}
      <ul className="mt-1.5">
        {checks.pulls.map((pull) => (
          <Pull key={pull.pr} pull={pull} {...shared} />
        ))}
      </ul>
    </section>
  );
}

function Pull({ pull, viewer, now, openURL, onCheck }: { pull: PullCheck } & Shared) {
  const { pr, state, check, start, running, error } = pull;
  const action = useAction();
  return (
    <li aria-label={`Pull request #${pr}`} className="flex flex-col gap-1 border-t py-2 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span>Pull request #{pr}</span>
        {state && <Badge variant="muted">{state}</Badge>}
        <span className="text-xs text-muted-foreground">
          {check ? (
            <>
              Checked <time dateTime={check.at} title={new Date(check.at).toLocaleString()}>{ago(check.at, now)}</time> at {check.head.slice(0, 7)}
            </>
          ) : (
            "No plan check yet"
          )}
        </span>
        {start && (
          <Button size="sm" className="ml-auto" disabled={action.busy} onClick={() => void action.run(() => onCheck(pr))}>
            {action.running ? "Starting…" : check ? "Check again" : "Check against the plan"}
          </Button>
        )}
      </div>
      {running && (
        <p role="status" className="text-xs">
          {running.waits ? `The plan check has not begun: ${running.waits}.` : "The plan check is under way…"}
        </p>
      )}
      {error && <ErrorMessage message={`The plan check has no result: ${error}`} className="text-xs" />}
      {action.error && <ErrorMessage message={action.error} className="text-xs" />}
      {check && <Result check={check} viewer={viewer} now={now} openURL={openURL} />}
    </li>
  );
}

function Result({ check, viewer, now, openURL }: { check: PlanCheck } & Omit<Shared, "onCheck">) {
  const { stale, findings, unverified, summary, acknowledged } = check;
  const html = useMemo(() => ({ __html: render(summary).html }), [summary]);
  // Nothing in the text of others navigates the window.
  function click(e: MouseEvent) {
    const link = (e.target as HTMLElement).closest("a");
    if (!link) return;
    e.preventDefault();
    if (link.dataset.external === "true") openURL(link.getAttribute("href") ?? "");
  }
  return (
    <div className="flex flex-col gap-1 text-xs wrap-anywhere">
      {stale && <p className="text-warning">Stale: {stale}.</p>}
      {findings.length > 0 && (
        <ul aria-label="Findings" className="list-disc pl-4.5">
          {findings.map(({ criterion, out_of_scope }, i) => (
            <li key={i}>{criterion ? `Does not meet ${criterion}` : `Out of scope: ${out_of_scope}`}</li>
          ))}
        </ul>
      )}
      {unverified.length > 0 && <p>Could not verify {unverified.join(", ")}</p>}
      {!findings.length && !unverified.length && <p className="text-muted-foreground">Every criterion is met, and nothing is out of scope.</p>}
      {acknowledged && (
        <p className="whitespace-pre-wrap">
          Accepted by {nameOf(acknowledged.author, viewer)} {ago(acknowledged.at, now)}: {acknowledged.reason}
        </p>
      )}
      {summary && (
        <details>
          <summary className="rounded-sm phone:py-3.5 text-muted-foreground">Summary</summary>
          <div className="markdown mt-1" dangerouslySetInnerHTML={html} onClick={click} />
        </details>
      )}
    </div>
  );
}
