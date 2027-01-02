import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cardsOf, conversation } from "@/lib/conversation";
import { crewPlans, questionLine, type AnyCrewmate } from "@/lib/crew";
import { working } from "@/lib/firstmate";
import { editsOf, type Project, type ProjectState } from "@/lib/project";
import { narrow, touch, useMedia } from "@/lib/screen";
import { ConflictCard } from "./Cards";
import { CrewPanel } from "./CrewPanel";
import { CrewSheet } from "./CrewSheet";
import { ErrorMessage } from "./ErrorMessage";
import { MessageBox } from "./MessageBox";
import { PlanView } from "./PlanView";
import { SetUp } from "./SetUp";
import { Start } from "./Start";
import { Talk } from "./Talk";

interface Props {
  /** The repository and its state. */
  app: Project;
  s: ProjectState;
  now: Date;
  /** Whether it is on the screen. */
  shown: boolean;
  /** Why no other repository could be added. */
  error: string;
  /** Without it no other repository is offered: a device may not add one. */
  onChoose?: () => Promise<void>;
}

function Page({ app, s, now, shown, error, onChoose }: Props) {
  const box = useRef<HTMLTextAreaElement>(null);
  const cards = useMemo(() => cardsOf(s.inbox, s.limit, s.decisions), [s.inbox, s.limit, s.decisions]);
  const items = useMemo(() => conversation(s.conversation, s.exchanges), [s.conversation, s.exchanges]);

  const crew = useMemo(() => crewPlans(s.work, s.crew, now), [s.work, s.crew, now]);
  const questions = useMemo(() => s.questions.map((q) => questionLine(q, now)), [s.questions, now]);

  // The line of the crewmates is open beside the conversation and folded beside
  // a plan and on a narrow screen, until the developer folds or opens it there.
  const place = s.current ? "plan" : "talk";
  const [lineOpen, setLineOpen] = useState({ talk: !useMedia(narrow), plan: false });
  const touched = useMedia(touch); // there the focus brings the keyboard
  const opener = useRef<HTMLElement | null>(null);
  const openCrewmate = (crewmate: AnyCrewmate) => {
    opener.current = document.activeElement as HTMLElement | null;
    app.openCrewmate(crewmate);
  };
  const closeCrewmate = useCallback(() => {
    if (!shown) return; // it hears Escape also while it is hidden
    app.closeCrewmate();
  }, [app, shown]);
  // The focus goes back to where it was, also when the back of the system
  // closed the session. On a touched screen it goes into no text box.
  const session = !!s.crewmate;
  const had = useRef(session);
  useEffect(() => {
    const closed = had.current && !session;
    had.current = session;
    if (!closed || !shown) return;
    const to = opener.current?.isConnected ? opener.current : box.current;
    if (!touched || !to?.matches("input, textarea")) to?.focus();
  }, [session, shown, touched]);

  const open = onChoose && (
    <Button variant="default" onClick={() => void onChoose()}>
      Open repository…
    </Button>
  );
  const other = onChoose && (
    <Button variant="ghost" onClick={() => void onChoose()}>
      Open another…
    </Button>
  );
  const openPlan = (id: string) => void app.openPlan(id);

  function page() {
    if (s.loading && !s.plans) {
      return (
        <p role="status" className="m-auto text-muted-foreground">
          Loading repository…
        </p>
      );
    }
    if (!s.plans && s.setup) return <SetUp repository={s.repository} setup={s.setup} other={other} onStart={app.setUp} onRetry={app.prepare} />;
    if (!s.plans) {
      return (
        <Start title="This repository did not open" action={open}>
          <ErrorMessage message={s.error} className="text-sm" />
          {onChoose && <p className="mt-3">Open a folder that is a repository of git.</p>}
        </Start>
      );
    }
    return (
      <>
        {s.error && <ErrorMessage message={s.error} className="m-3 mb-0" />}
        {!!s.lastSync?.conflicts.length && <ConflictCard conflicts={s.lastSync.conflicts} onOpen={openPlan} onKeep={app.keepDocuments} />}
        {s.current ? (
          <div className="min-h-0 flex-1">
            <PlanView
              key={s.current.short_id}
              plan={s.current}
              onBack={() => void app.back()}
              openURL={app.openURL}
              onSend={app.send}
              onReply={app.reply}
              claude={{ turn: s.turn, ...app.claude }}
              onAskClaude={app.askClaude}
              onApprove={app.approve}
              onSubmit={app.submit}
              edits={editsOf(s)}
              onEdit={app.edit}
              onSave={app.saveEdit}
              work={s.work?.plans.find((p) => p.short_id === s.current?.short_id)}
              now={now}
              notes={Object.fromEntries((s.inbox?.work.paused ?? []).filter((p) => p.short_id === s.current?.short_id).map((p) => [p.task.id, p.note]))}
              onCopy={app.copyText}
              onStart={() => app.startWork(s.current!.short_id)}
              onDone={app.finish}
              checks={s.checks}
              onCheck={app.startCheck}
            />
          </div>
        ) : (
          <Talk
            items={items}
            cards={cards}
            plans={s.plans.length > 0}
            error={s.logError}
            onOpen={openPlan}
            onAnswer={app.decide.answer}
            onSkip={app.decide.skip}
            onDecide={app.takeGate}
            onAccept={app.acceptFindings}
            onPullRequest={app.openPullRequest}
            onResume={app.resumeCrew}
            now={now}
            onDone={() => !touched && box.current?.focus()}
          />
        )}
        {/* A narrow screen hides both while the developer writes in the plan (style.css). */}
        <div className="below-plan contents">
          <CrewPanel plans={crew} questions={questions} limit={s.limit} now={now} onResume={app.resumeCrew} onAutoResume={app.setAutoResume} open={lineOpen[place]} onFold={(open) => setLineOpen({ ...lineOpen, [place]: open })} onOpen={openCrewmate} />
          <MessageBox
            box={box}
            working={working(s.exchanges)}
            waiting={s.exchanges.filter((x) => x.status === "queued").length}
            onSend={app.talk}
            onStop={app.stopFirstmate}
            first={!s.current && !items.length && !cards.count}
          />
        </div>
      </>
    );
  }

  // Without a box of its own, so that it stands beside the list as if it were alone.
  return (
    <div hidden={!shown} className={shown ? "contents" : undefined}>
      <main className="flex min-w-0 flex-1 flex-col">
        {error && <ErrorMessage message={error} className="m-3 mb-0" />}
        {page()}
      </main>
      {s.crewmate && <CrewSheet key={s.crewmate.id} crewmate={s.crewmate} now={now} read={app.readCrewLog} onSay={app.steerCrewmate} onStop={app.stopCrewmate} onAllow={app.allowCrewmate} readReports={app.readCrewReports} onEnd={app.endCrewmate} openURL={app.openURL} onClose={closeCrewmate} />}
    </div>
  );
}

/**
 * ProjectPage is what stands beside the list for one repository: the
 * conversation with the First mate or an open plan, and the session of a
 * crewmate. One that is not on the screen stays hidden in the page, with all
 * that was typed and the place in the conversation (ADR 0129). It is not drawn
 * again before it is back.
 */
export const ProjectPage = memo(Page, (before, next) => !before.shown && !next.shown);
