import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { nearestRef, type ClaudeActions } from "@/lib/claude";
import { beginEdit, docNames, type Doc, type Edit } from "@/lib/edit";
import { activeHeading, render, withoutFrontMatter } from "@/lib/markdown";
import { narrow, touch, useMedia } from "@/lib/screen";
import { counts } from "@/lib/threads";
import { cn } from "@/lib/utils";
import type { Message, PlanChecks as Checks, PlanDetail, Ref, WorkPlan } from "@shared/types";
import { ApproveBox, gateOf } from "./ApproveBox";
import { Discussion, type AskTarget } from "./Discussion";
import { DocumentEditor } from "./DocumentEditor";
import { Outline } from "./Outline";
import { PlanChecks } from "./PlanChecks";
import { Copy, PhaseLine, TaskList } from "./PlanWork";

const ok = async () => {};
const noClaude: ClaudeActions = { turn: null, answer: ok, stop: ok, askAgain: ok };

/**
 * decorate gives each heading and criterion of plan.md that a Message may
 * point at the number of its Messages, "Comment on this" and "Ask Claude"; the
 * ids are those of refs. Folded, one button "⋯" stands for both until it is
 * pressed, because a finger does not hover.
 */
function decorate(article: HTMLElement, messages: Message[], refs: Ref[], folded: boolean): void {
  const n = counts(messages);
  const open = [...article.querySelectorAll(".part-more[aria-expanded=true]")].map((x) => x.parentElement!.id);
  article.querySelectorAll(".msg-count, .part-action").forEach((x) => x.remove());
  for (const target of article.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id], h4[id], h5[id], h6[id], li.criterion")) {
    const ref = `plan.md#${target.id}`;
    if (!refs.some((r) => r.ref === ref)) continue;
    const count = n.get(ref);
    if (count) {
      const badge = document.createElement("span");
      badge.className = "msg-count";
      badge.title = `${count} Message${count === 1 ? "" : "s"}`;
      badge.textContent = String(count);
      target.append(badge);
    }
    if (folded) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "part-action part-more";
      more.textContent = "⋯";
      more.setAttribute("aria-label", "Comment or ask Claude");
      more.setAttribute("aria-expanded", String(open.includes(target.id)));
      target.append(more);
    }
    for (const [name, text] of [["commentRef", "Comment on this"], ["askRef", "Ask Claude"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "part-action";
      button.dataset[name] = ref;
      button.textContent = text;
      target.append(button);
    }
  }
}

/** still says that the person asked the system for less motion. */
const still = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Part is what of the page a narrow screen shows. */
type Part = "document" | "outline" | "discussion" | "gate";

const find = (article: HTMLElement | null, id: string) => article?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`) ?? null;

interface Props {
  plan: PlanDetail;
  onBack: () => void;
  openURL: (url: string) => void;
  onSend?: (ref: string, body: string, to: string[]) => Promise<void>;
  onReply?: (id: string, body: string, to: string[]) => Promise<void>;
  claude?: ClaudeActions;
  onAskClaude?: (ref: string, body: string) => Promise<void>;
  onApprove?: (note: string) => Promise<void>;
  onSubmit?: () => Promise<void>;
  /** The documents that are edited. */
  edits?: Partial<Record<Doc, Edit>>;
  /** Keeps what is typed in a document; null ends its edit. */
  onEdit?: (doc: Doc, edit: Edit | null) => void;
  onSave?: (doc: Doc) => Promise<void>;
  /** What goes on with the plan; null while the app does not know. */
  work?: WorkPlan | null;
  now?: Date;
  /** What the last Handoff of each Paused Task says, by its ID. */
  notes?: Record<string, string>;
  onCopy?: (text: string) => Promise<void>;
  /** Has the app work on the plan. */
  onStart?: () => Promise<void>;
  /** Marks the plan done, with a reason also without a required plan check. */
  onDone?: (reason: string) => Promise<void>;
  /** The plan checks of its pull requests; null while the app does not know. */
  checks?: Checks | null;
  onCheck?: (pr: number) => Promise<void>;
}

/**
 * PlanView is the page of one plan: what goes on with it, its Tasks, the Plan
 * document or the Intent with an outline, the Discussion and its Gates. On a
 * draft its author edits both documents here (ADR 0125). A narrow screen shows
 * one of its parts at a time, each one tap away (ADR 0135).
 */
export function PlanView({
  plan,
  onBack,
  openURL,
  onSend = ok,
  onReply = ok,
  claude = noClaude,
  onAskClaude = ok,
  onApprove = ok,
  onSubmit = ok,
  edits = {},
  onEdit = () => {},
  onSave = ok,
  work = null,
  now = new Date(),
  notes = {},
  onCopy = ok,
  onStart = ok,
  onDone = ok,
  checks = null,
  onCheck = ok,
}: Props) {
  const { messages, refs } = plan;
  const [askTarget, setAskTarget] = useState<AskTarget | null>(null);
  const [selectedRef, setSelectedRef] = useState("");
  // The "Ask Claude" button over a text selection in the document.
  const [selection, setSelection] = useState<(AskTarget & { x: number; y: number }) | null>(null);

  const [shown, setShown] = useState<Doc>("plan");
  const hasPlan = plan.plan !== null;
  const doc: Doc = hasPlan ? shown : "intent";
  const edit = edits[doc];
  const editing = !!edit;
  // The action of the plan says whether the viewer may begin an edit now. One
  // that runs stays also when that changes: it has what they typed.
  const editable = plan.actions.some((action) => action.name === "edit" && action.allowed);
  // The Gates are about what is saved.
  const unsaved = (["plan", "intent"] as const).filter((name) => edits[name]);

  const slim = useMedia(narrow);
  const touched = useMedia(touch);
  const gate = gateOf(plan);
  const gateName = gate || (unsaved.length || plan.approvals_in_words.length ? "Approvals" : "");
  const [chosen, setChosen] = useState<Part>("document");
  const part: Part = chosen === "gate" && !gateName ? "document" : chosen; // the Gate goes when it is taken
  const away = (name: Part) => (slim && part !== name) || undefined;
  /** The place in the document while another part is shown: the page gets higher and lower under it. */
  const place = useRef(0);
  const discussion = useRef<HTMLElement>(null);
  /** How often the box to write was called up from the document. */
  const [called, setCalled] = useState(0);

  /** go shows a part of the page on a narrow screen; in a wide one all are there. */
  function go(next: Part) {
    if (!slim) return;
    const at = document.activeElement;
    if (at instanceof HTMLElement && at.matches("input, textarea")) at.blur(); // a hidden field would keep the keyboard
    if (part === "document") place.current = scroller.current?.scrollTop ?? 0;
    setChosen(next);
  }

  function choose(next: Doc) {
    if (next !== doc) place.current = 0;
    setShown(next);
  }

  /** write shows the box for a comment or a Question to Claude. */
  function write() {
    go("discussion");
    setCalled((n) => n + 1);
  }

  // A reload brings the same text in new objects; the document is made anew
  // only for another text.
  const criteria = plan.acceptance_criteria.join("\n");
  const rendered = useMemo(
    () => (doc === "plan" ? render(plan.plan ?? "", criteria.split("\n")) : render(withoutFrontMatter(plan.intent))),
    [doc, plan.plan, plan.intent, criteria],
  );
  const html = useMemo(() => ({ __html: rendered.html }), [rendered]);

  const scroller = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const [active, setActive] = useState("");
  useEffect(() => setActive(rendered.headings[0]?.id ?? ""), [rendered]);

  useLayoutEffect(() => {
    if (part === "document" && scroller.current) scroller.current.scrollTop = place.current;
  }, [part]);
  useLayoutEffect(() => {
    if (called && discussion.current) discussion.current.scrollTop = 0;
  }, [called]);

  useLayoutEffect(() => {
    if (article.current && doc === "plan") decorate(article.current, messages, refs, slim);
  }, [doc, rendered, messages, refs, slim, editing]); // the article is another one after an edit

  // The focus goes into the text when an edit begins, and back when it ends
  // and has left the focus nowhere. On a touched screen the developer touches
  // the text where they want to write, because the focus brings the keyboard.
  const field = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const before = useRef({ doc, editing });
  useEffect(() => {
    const { doc: last, editing: was } = before.current;
    before.current = { doc, editing };
    if (last !== doc || was === editing) return;
    if (editing) {
      if (!touched) field.current?.focus();
    } else if (document.activeElement === document.body) (editButton.current ?? article.current)?.focus();
  }, [doc, editing, touched]);

  // The part of the plan to scroll to once its document is shown.
  const [target, setTarget] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (!target) return;
    find(article.current, target.id)?.scrollIntoView({ behavior: still() ? "auto" : "smooth", block: "start" });
    setActive(target.id);
  }, [target]);
  function select(id: string) {
    go("document");
    setTarget({ id });
  }

  /** showRef shows the part of the plan a Message points at. */
  function showRef(ref: string) {
    const intent = ref === "intent.md";
    if (!intent && !ref.startsWith("plan.md")) return;
    go("document");
    choose(intent ? "intent" : "plan");
    if (intent) return;
    const id = ref.slice("plan.md#".length);
    if (id) select(id);
  }

  function scrolled() {
    const el = article.current;
    if (!el) return;
    const base = scroller.current!.getBoundingClientRect().top;
    const tops = rendered.headings.flatMap((h) => {
      const heading = find(el, h.id);
      return heading ? [{ id: h.id, top: heading.getBoundingClientRect().top - base }] : [];
    });
    setActive(activeHeading(tops, 0, 16));
  }

  /** selected offers Ask Claude under the text that is selected in the document. */
  function selected() {
    const el = article.current!;
    const chosen = window.getSelection();
    const quote = chosen?.toString().trim() ?? "";
    if (!chosen || !quote || chosen.rangeCount === 0 || !el.contains(chosen.anchorNode)) return setSelection(null);
    const range = chosen.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    setSelection({
      ref: nearestRef(el, range.startContainer, doc, refs),
      quote,
      x: Math.max(0, Math.min(rect.left - box.left, box.width - 100)),
      y: rect.bottom - box.top + 4,
    });
  }

  /** begin starts an edit with the document as it is shown now. */
  function begin() {
    setSelection(null);
    onEdit(doc, beginEdit((doc === "plan" ? plan.plan : plan.intent) ?? ""));
  }

  function askSelection() {
    if (!selection) return;
    setAskTarget({ ref: selection.ref, quote: selection.quote });
    write();
    setSelection(null);
  }

  // Without a mouse: Shift and the arrows select from the heading in view on,
  // with Ctrl word by word, and Enter asks Claude about it. Chromium extends a
  // selection only where one can write.
  function keyDown(e: KeyboardEvent) {
    const el = article.current!;
    if (e.target !== el) return;
    if (e.key === "Enter" && selection) {
      e.preventDefault();
      return askSelection();
    }
    const [direction, unit] = { ArrowRight: ["forward", "character"], ArrowLeft: ["backward", "character"], ArrowDown: ["forward", "line"], ArrowUp: ["backward", "line"] }[e.key] ?? [];
    const chosen = window.getSelection();
    if (!e.shiftKey || !direction || !chosen) return;
    e.preventDefault();
    if (!chosen.anchorNode || !el.contains(chosen.anchorNode)) chosen.collapse(find(el, active) ?? el.querySelector(".markdown"), 0);
    chosen.modify("extend", direction, unit === "character" && (e.ctrlKey || e.altKey) ? "word" : unit);
    selected();
  }

  // Links: external ones open in the system browser, in-document ones scroll;
  // nothing navigates the app's own window.
  function click(e: MouseEvent) {
    const at = e.target as HTMLElement;
    const more = at.closest(".part-more");
    if (more) return more.setAttribute("aria-expanded", String(more.getAttribute("aria-expanded") !== "true"));
    const ask = at.closest<HTMLElement>("[data-ask-ref]");
    if (ask) {
      setAskTarget({ ref: ask.dataset.askRef!, quote: "" });
      return write();
    }
    const comment = at.closest<HTMLElement>("[data-comment-ref]");
    if (comment) {
      setSelectedRef(comment.dataset.commentRef!);
      if (slim) setAskTarget(null); // it would have the place of the comment
      return write();
    }
    const link = at.closest("a");
    if (!link) return;
    e.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (link.dataset.external === "true") openURL(href);
    else if (href.startsWith("#")) select(decodeAnchor(href.slice(1)));
  }

  const you = !!plan.viewer.email && plan.viewer.email.toLowerCase() === plan.author.email.toLowerCase();
  const created = plan.created ? new Date(plan.created).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";

  const tab = (name: Doc) => (
    <Button role="tab" aria-selected={doc === name} variant={doc === name ? "outline" : "ghost"} className={cn("h-7 flex-1 px-1.5 text-xs", doc !== name && "font-normal text-muted-foreground")} onClick={() => (go("document"), choose(name))}>
      {docNames[name]}
    </Button>
  );

  const partTab = (name: Part, text: string, count = 0) => (
    <Button role="tab" aria-selected={part === name} variant="ghost" className={cn("h-11 flex-auto rounded-none border-b-2 px-1.5", part === name ? "border-foreground" : "border-transparent font-normal text-muted-foreground")} onClick={() => go(name)}>
      {text}
      {count > 0 && <span className="text-xs text-muted-foreground">{count}</span>}
    </Button>
  );
  // On a narrow screen a part lies over the document, which keeps its place.
  const over = "phone:absolute phone:inset-0 phone:z-10 phone:max-h-none phone:overflow-y-auto phone:border-0 phone:bg-background";

  const person = plan.author.name || plan.author.email;
  const quiet = "h-auto bg-transparent px-1 py-0 font-normal";

  const facts = (
    <>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-muted-foreground">
        <Badge variant="muted">{plan.state}</Badge>
        <span>
          by {person}
          {you && (
            <>
              {" "}
              <strong className="font-medium">(You)</strong>
            </>
          )}
        </span>
        {created && <span>created {created}</span>}
        {(plan.state === "in-review" || plan.state === "approved") && (
          <span>
            {plan.approvals} of {plan.required_approvals} approvals
          </span>
        )}
        {plan.labels.length > 0 && <span>{plan.labels.join(", ")}</span>}
        <Copy text={plan.short_id} label={`Copy ${plan.short_id}`} onCopy={onCopy} className={quiet}>
          {plan.short_id}
        </Copy>
      </div>
      {work?.phase && <PhaseLine plan={work} phase={work.phase} viewer={plan.viewer} onStart={onStart} onDone={onDone} />}
    </>
  );

  return (
    <div className="plan-page flex h-full flex-col">
      <header className="flex flex-none flex-col gap-2 border-b phone:border-b-0 px-7 phone:px-4 pt-4 phone:pt-1 pb-3 phone:pb-0">
        <div className="flex items-start gap-2 phone:items-center">
          <Button variant="ghost" size="icon" className="-ml-4 shrink-0" aria-label="Back to the First mate" title="Back to the First mate" onClick={onBack}>
            <svg width="9" height="13" viewBox="0 0 9 13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7 1.500l-5 5 5 5" />
            </svg>
          </Button>
          <h2 className="min-w-0 text-xl phone:text-base phone:line-clamp-2 font-semibold tracking-tight wrap-anywhere">{plan.title}</h2>
        </div>
        {!slim && facts}
      </header>
      {slim && (
        <div role="tablist" aria-label="Parts of the page" className="plan-parts flex flex-none border-b px-2.5">
          {partTab("document", "Document")}
          {partTab("outline", "Outline")}
          {partTab("discussion", "Discussion", messages.length)}
          {gateName && partTab("gate", gateName)}
        </div>
      )}
      {/* A narrow window has the outline above the Discussion, a wide one has it at the left. */}
      <div className="grid phone:relative phone:flex phone:flex-col min-h-0 flex-1 grid-cols-[minmax(0,1fr)_18.5rem] grid-rows-[fit-content(35%)_minmax(0,1fr)] min-[1400px]:grid-cols-[13rem_minmax(0,1fr)_20rem] min-[1400px]:grid-rows-[minmax(0,1fr)]">
        <aside aria-label="Document" hidden={away("outline")} className={cn("col-start-2 row-start-1 min-h-0 overflow-y-auto border-b border-l p-3 min-[1400px]:col-start-1 min-[1400px]:border-0", over)}>
          <div className="mb-2 flex gap-1" role="tablist">
            {hasPlan && tab("plan")}
            {tab("intent")}
          </div>
          <Outline headings={editing ? [] : rendered.headings} active={active} onSelect={select} />
        </aside>
        <div className="col-start-1 row-span-2 row-start-1 flex min-h-0 min-w-0 flex-col phone:flex-1 min-[1400px]:col-start-2 min-[1400px]:row-span-1">
          <div className="contents" inert={away("document")}>
            {edit ? (
              <DocumentEditor key={doc} name={docNames[doc]} edit={edit} field={field} onType={(text) => onEdit(doc, { ...edit, text })} onSave={() => onSave(doc)} onCancel={() => onEdit(doc, null)} />
            ) : (
              <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" onScroll={scrolled}>
                {slim && <div className="flex flex-col gap-2 border-b px-4 py-3">{facts}</div>}
                {work && work.tasks.length > 0 && (work.phase || work.state === "done") && <TaskList plan={work} viewer={plan.viewer} now={now} notes={notes} />}
                {checks && <PlanChecks checks={checks} viewer={plan.viewer} now={now} openURL={openURL} onCheck={onCheck} />}
                {editable && (
                  <div className="mx-auto flex max-w-3xl justify-end px-7 phone:px-4 pt-3">
                    <Button ref={editButton} size="sm" onClick={begin}>
                      Edit the {docNames[doc]}
                    </Button>
                  </div>
                )}
                <article ref={article} tabIndex={0} aria-label="Document" aria-description="Shift and the arrow keys select text, Enter asks Claude about it" className="relative -outline-offset-2 mx-auto max-w-3xl px-7 phone:px-4 pt-1 pb-12 text-base" onClick={click} onMouseUp={selected} onKeyDown={keyDown}>
                  <div className="markdown" dangerouslySetInnerHTML={html} />
                  {selection && (
                    <Button
                      variant="default"
                      size="sm"
                      className="absolute z-2"
                      style={{ left: selection.x, top: selection.y }}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseUp={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        askSelection();
                      }}
                    >
                      Ask Claude
                    </Button>
                  )}
                </article>
              </div>
            )}
          </div>
          <div hidden={away("gate")} className={cn("contents phone:block", over)}>
            {unsaved.length > 0 && (
              <div role="note" className="border-t px-7 phone:px-4 py-2 text-muted-foreground">
                Not saved yet: {unsaved.map((name) => docNames[name]).join(", ")}. Save or cancel before you submit or approve.
              </div>
            )}
            <div hidden={unsaved.length > 0}>
              <ApproveBox plan={plan} onApprove={onApprove} onSubmit={onSubmit} />
            </div>
          </div>
        </div>
        <aside ref={discussion} hidden={away("discussion")} className={cn("col-start-2 row-start-2 min-h-0 overflow-y-auto border-l min-[1400px]:col-start-3 min-[1400px]:row-start-1", over)}>
          <Discussion
            messages={messages}
            refs={refs}
            viewer={plan.viewer.email}
            selectedRef={selectedRef}
            onSelectRef={setSelectedRef}
            onRef={showRef}
            onSend={onSend}
            onReply={onReply}
            claude={claude}
            askTarget={askTarget}
            onAskTarget={setAskTarget}
            onAskClaude={onAskClaude}
          />
        </aside>
      </div>
    </div>
  );
}

/** decodeAnchor decodes the anchor of a link; one that is not encoded well stays as it is. */
function decodeAnchor(anchor: string): string {
  try {
    return decodeURIComponent(anchor);
  } catch {
    return anchor;
  }
}
