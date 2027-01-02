import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAction } from "@/lib/action";
import { limitWords } from "@/lib/crew";
import { cn } from "@/lib/utils";
import type { Conflict, CrewLimit, Decision, InboxFinding, InboxMerge, InboxQuestion } from "@shared/types";
import { ErrorMessage } from "./ErrorMessage";
import { ReasonForm, Refusal } from "./FinishBox";

type Open = (id: string) => void;

function Card({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className={cn("flex flex-col gap-2.5 rounded-2xl p-4", className)}>
      {children}
    </div>
  );
}

const waits = "bg-warning-background";

/** PlanLink names the plan of a card and leads to it. */
const PlanLink = ({ plan, onOpen }: { plan: { short_id: string; title: string }; onOpen: Open }) => (
  <Button variant="link" size="text" className="min-w-0 shrink text-left whitespace-normal underline" onClick={() => onOpen(plan.short_id)}>
    {plan.title}
  </Button>
);

interface QuestionProps {
  question: InboxQuestion;
  onOpen: Open;
  onAnswer: (id: string, body: string) => Promise<void>;
  onSkip: (id: string) => Promise<void>;
  /** Set when the Question waits no more but the answer was refused: takes the card away. */
  onDismiss?: () => void;
}

/**
 * QuestionCard is a Question to the developer: one click on an option records
 * it, the recommended one is marked and none is picked, and a field takes an
 * answer of their own, word for word. Skip shows only on a Grill Question, the
 * only kind that can be skipped. A Grill Question says Grill, not its
 * author: the agent asked it as the developer. After a refusal the card stays
 * with its reason and what was typed.
 */
export function QuestionCard({ question, onOpen, onAnswer, onSkip, onDismiss }: QuestionProps) {
  const [text, setText] = useState("");
  const { busy, error, run } = useAction();

  function own(e: FormEvent) {
    e.preventDefault();
    if (text.trim()) void run(() => onAnswer(question.id, text));
  }

  return (
    <Card label={`Question on ${question.title}`} className={waits}>
      <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
        <PlanLink plan={question} onOpen={onOpen} />
        <span>· {question.grill ? "Grill" : `from ${question.author.name || question.author.email}`}</span>
      </p>
      <p className="text-base whitespace-pre-wrap">{question.body}</p>
      {question.options.length > 0 && (
        <div className="flex flex-col gap-1.5" role="group" aria-label="Choices">
          {question.options.map((option, i) => (
            <Button key={i} className="h-auto min-h-8 justify-between py-1.5 text-left font-normal whitespace-normal" disabled={busy} onClick={() => void run(() => onAnswer(question.id, option))}>
              {option}
              {option === question.recommended && <span className="text-xs text-muted-foreground"> Recommended</span>}
            </Button>
          ))}
        </div>
      )}
      <form className="flex gap-1.5 phone:flex-wrap" onSubmit={own}>
        <Input className="phone:basis-full" value={text} onChange={(e) => setText(e.target.value)} placeholder="Your own answer" aria-label="Your own answer" disabled={busy} />
        <Button type="submit" disabled={busy || !text.trim()}>
          Answer
        </Button>
        {question.grill && (
          <Button variant="ghost" disabled={busy} onClick={() => void run(() => onSkip(question.id))}>
            Skip
          </Button>
        )}
      </form>
      {error && <ErrorMessage message={error} className="border p-2 text-xs" />}
      {onDismiss && !busy && (
        <p className="flex items-center gap-3 text-xs text-muted-foreground">
          This Question does not wait for you any more.
          <Button size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        </p>
      )}
    </Card>
  );
}

/**
 * DecisionCard is a final Gate that the developer asked the First mate for. Only
 * the press on its button takes it; a refusal stays on the card.
 */
export function DecisionCard({ decision, onOpen, onDecide }: { decision: Decision; onOpen: Open; onDecide: (yes: boolean, reason?: string) => Promise<void> }) {
  const { busy, error, run } = useAction();
  const closes = decision.gate === "close";
  return (
    <Card label={`${closes ? "Close" : "Finish"} ${decision.title}`} className={waits}>
      <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
        <PlanLink plan={decision} onOpen={onOpen} />
        <span>· {decision.short_id}</span>
      </p>
      <p className="text-base">{closes ? "Close this plan for good? It can no longer be edited, reviewed or built." : "Mark this plan as done for good?"}</p>
      <p className="text-xs text-muted-foreground wrap-anywhere">You wrote: “{decision.words}”</p>
      <div className="flex gap-1.5">
        <Button variant="default" disabled={busy} onClick={() => void run(() => onDecide(true))}>
          {closes ? "Close the plan" : "Mark as done"}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => void run(() => onDecide(false))}>
          Not now
        </Button>
      </div>
      {error && <Refusal error={error} busy={busy} onDone={(reason) => void run(() => onDecide(true, reason))} />}
    </Card>
  );
}

/** MergeCard is a pull request that waits for the developer's merge, which happens on GitHub. */
export function MergeCard({ merge, onOpen, onPullRequest }: { merge: InboxMerge; onOpen: Open; onPullRequest: (number: number) => Promise<void> }) {
  const { busy, error, run } = useAction();
  return (
    <Card label={`Pull request #${merge.pr}`} className="border">
      <div className="flex items-center gap-3 phone:flex-wrap">
        <div className="min-w-0 flex-1 phone:basis-full">
          <p className="font-medium">Pull request #{merge.pr} waits for your merge</p>
          <PlanLink plan={merge} onOpen={onOpen} />
        </div>
        <Button variant="default" disabled={busy} onClick={() => void run(() => onPullRequest(merge.pr))}>
          Open on GitHub
        </Button>
      </div>
      {error && <ErrorMessage message={error} className="text-xs" />}
    </Card>
  );
}

/** LimitCard is all the work of the clone that waits at the limit of the Claude subscription, until the developer resumes it (#323). */
export function LimitCard({ limit, now, onResume }: { limit: CrewLimit; now: Date; onResume: () => Promise<void> }) {
  const { busy, running, error, run } = useAction();
  return (
    <Card label="Limit of the Claude subscription" className={waits}>
      <div className="flex items-center gap-3 phone:flex-wrap">
        <div className="min-w-0 flex-1 wrap-anywhere phone:basis-full">
          <p className="text-base">{limitWords(limit, now).limit}</p>
          <p className="text-xs text-muted-foreground">
            {limit.waiting.slice(0, 3).join(", ")}
            {limit.waiting.length > 3 && ` and ${limit.waiting.length - 3} more`} {limit.waiting.length === 1 ? "waits" : "wait"} with all work kept.
          </p>
        </div>
        <Button variant="default" disabled={busy} onClick={() => void run(onResume)}>
          {running ? "Resuming…" : "Resume"}
        </Button>
      </div>
      {error && <ErrorMessage message={error} className="text-xs" />}
    </Card>
  );
}

/** FindingCard is a mismatch that a plan check found. The developer has it fixed, or accepts it with a reason, which covers all that this check found. */
export function FindingCard({ finding, others, onOpen, onAccept }: { finding: InboxFinding; others: number; onOpen: Open; onAccept: (check: string, reason: string) => Promise<void> }) {
  const { pr, criterion, out_of_scope } = finding;
  const { busy, error, run } = useAction();
  return (
    <Card label={`Finding on pull request #${pr}`} className={waits}>
      <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
        <PlanLink plan={finding} onOpen={onOpen} />
      </p>
      <p className="text-base">
        {criterion ? `Pull request #${pr} does not meet ${criterion}.` : `Pull request #${pr} has a change that is out of scope: ${out_of_scope}`}
      </p>
      <p className="text-xs text-muted-foreground">Have the pull request fixed, or accept it as it is{others > 0 && `, with ${others === 1 ? "the other Finding" : `the ${others} other Findings`} of this check`}.</p>
      <ReasonForm label="Why you accept it" button="Accept" busy={busy} onReason={(reason) => void run(() => onAccept(finding.check, reason))} />
      {error && <ErrorMessage message={error} className="border p-2 text-xs" />}
    </Card>
  );
}

const documents = { "plan.md": "Plan document", "intent.md": "Intent" };

/** ConflictCard names the documents that the developer and somebody else changed differently. One press keeps the whole version of one side; until then nothing is synced. */
export function ConflictCard({ conflicts, onOpen, onKeep }: { conflicts: Conflict[]; onOpen: Open; onKeep: (mine: boolean) => Promise<void> }) {
  const { busy, error, run } = useAction();
  return (
    <Card label="Two versions of a document" className={cn(waits, "m-3 mb-0")}>
      <p className="text-base">You and somebody else changed the same document. Nothing is shared until you keep one version.</p>
      <ul className="flex flex-col gap-0.5">
        {conflicts.map((one) => (
          <li key={`${one.short_id} ${one.document}`} className="flex flex-wrap items-baseline gap-x-1.5">
            <PlanLink plan={one} onOpen={onOpen} />
            <span className="text-xs text-muted-foreground">· {documents[one.document]}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button disabled={busy} onClick={() => void run(() => onKeep(true))}>
          Keep mine
        </Button>
        <Button disabled={busy} onClick={() => void run(() => onKeep(false))}>
          Keep theirs
        </Button>
        <span className="ml-1 text-xs text-muted-foreground">The other version stays in the history of the plans.</span>
      </div>
      {error && <ErrorMessage message={error} className="border p-2 text-xs" />}
    </Card>
  );
}
