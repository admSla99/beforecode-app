import { memo, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cardsOf } from "@/lib/conversation";
import { planGroups, searchPlans, stateWord, waitingOf, type PlanRow } from "@/lib/plans";
import { atWork, type ProjectState } from "@/lib/project";
import { cn } from "@/lib/utils";
import { ErrorMessage } from "./ErrorMessage";
import { namesOf } from "./RepositoryMenu";

interface Props {
  /** Set on a narrow screen while the page is shown in its place. */
  hidden?: boolean;
  projects: readonly ProjectState[];
  /** The repository on the screen. */
  repository: string;
  /** Those whose plans are folded. */
  folded: readonly string[];
  /** The day of today: how long a done plan shows goes by it. */
  day: string;
  onHome: (repository: string) => void;
  onOpen: (repository: string, id: string) => void;
  onFold: (repository: string, folded: boolean) => void;
  /** The repository on the screen above the list and the offer of an update below it. */
  top?: ReactNode;
  bottom?: ReactNode;
}

const heading = "mt-4 mb-1 px-2 text-xs font-medium";
const quiet = "shrink-0 text-xs text-muted-foreground tabular-nums";

const waits = (n: number, what: string) => (
  <span className="shrink-0 text-xs font-semibold text-warning tabular-nums">
    {n}
    <span className="sr-only"> {what}</span>
  </span>
);
export const thingsWait = (n: number) => n > 0 && waits(n, n === 1 ? "thing waits for you" : "things wait for you");

function wordOf({ word, need }: PlanRow) {
  if (!word) return null;
  if (need) return waits(Number(word), word === "1" ? "open Question" : "open Questions");
  return (
    <span className={quiet}>
      {word}
      {word.includes("/") && <span className="sr-only"> Tasks done</span>}
    </span>
  );
}

/** Row opens a plan or a conversation. */
function Row({ title, chosen, onOpen, children }: { title: string; chosen: boolean; onOpen: () => void; children?: ReactNode }) {
  return (
    <button
      type="button"
      className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left -outline-offset-2 hover:bg-accent phone:min-h-11", chosen && "bg-accent")}
      aria-current={chosen ? "page" : undefined}
      title={title}
      onClick={onOpen}
    >
      <span className="min-w-0 flex-1 truncate">{title}</span> {children}
    </button>
  );
}

interface ProjectProps extends Pick<Props, "day" | "onHome" | "onOpen" | "onFold"> {
  project: ProjectState;
  /** What it is called, "" when it is the only one: then the list has no name of it. */
  name: string;
  shown: boolean;
  folded: boolean;
}

/**
 * ProjectPlans is one repository of the list with its plans, each once, in the
 * group of what goes on with it. The only one has a row for the First mate in
 * place of its name.
 */
const ProjectPlans = memo(function ProjectPlans({ project, name, shown, folded, day, onHome, onOpen, onFold }: ProjectProps) {
  const { repository, work, plans, inbox, limit, decisions, current, workError, error, lastSync, loading } = project;
  const groups = useMemo(() => planGroups({ work, plans: plans ?? [], inbox }, new Date(day)), [work, plans, inbox, day]);
  const cards = useMemo(() => cardsOf(inbox, limit, decisions), [inbox, limit, decisions]);
  /** Nothing of it could be read: one reason says so for all. */
  const failed = !plans && !loading && !!error;
  const open = shown ? (current?.short_id ?? "") : null;
  const list = (
    <>
      {workError && !(name && failed) && <ErrorMessage message={workError} className="mt-3 text-xs" />}
      {groups.map((g) => (
        <section key={g.id} aria-label={g.title}>
          <h2 className={cn(heading, name && "mt-2", g.id === "you" ? "text-warning" : "text-muted-foreground")}>{g.title}</h2>
          {g.rows.map((p) => (
            <Row key={p.short_id} title={p.title} chosen={p.short_id === open} onOpen={() => onOpen(repository, p.short_id)}>
              {wordOf(p)}
            </Row>
          ))}
        </section>
      ))}
    </>
  );
  if (!name) {
    return (
      <>
        <Row title="First mate" chosen={open === ""} onOpen={() => onHome(repository)}>
          {thingsWait(cards.count)}
        </Row>
        {list}
      </>
    );
  }
  const word = failed ? "Did not open" : lastSync && !lastSync.ok ? "Not synced" : "";
  // A folded one is marked for the plan in it that is open.
  const chosen = open === "" || (folded && !!open);
  return (
    <section aria-label={name} className="mt-3 first:mt-1">
      <div className={cn("flex items-center rounded-lg hover:bg-accent", chosen && "bg-accent")}>
        <button type="button" className="shrink-0 self-stretch rounded-lg px-1.5 phone:min-w-11 phone:px-4 text-muted-foreground -outline-offset-2" aria-expanded={!folded} aria-label={`Plans of ${name}`} onClick={() => onFold(repository, !folded)}>
          <svg className={cn(folded && "-rotate-90")} width="9" height="9" viewBox="0 0 9 9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1.5 3l3 3 3-3" />
          </svg>
        </button>
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pr-2 phone:min-h-11 text-left -outline-offset-2" aria-current={open === "" ? "page" : chosen || undefined} title={repository} onClick={() => onHome(repository)}>
          <span className="min-w-0 flex-1 truncate font-semibold">
            <span className="sr-only">First mate of</span>{" "}
            {name}
          </span>{" "}
          {atWork(project) && (
            <span className="shrink-0">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" strokeWidth="3" strokeLinecap="round" stroke="currentColor" aria-hidden="true">
                <circle cx="12" cy="12" r="10" opacity=".2" />
                <path className="origin-center animate-spin" d="M12 2a10 10 0 0 1 10 10" />
              </svg>
              <span className="sr-only">works</span>
            </span>
          )}{" "}
          {word && <span className="shrink-0 text-xs text-warning">{word}</span>} {thingsWait(waitingOf(groups, cards))}
        </button>
      </div>
      {!folded && (
        <div className="pl-3">
          {failed && <ErrorMessage message={error} className="mt-1 text-xs" />}
          {list}
        </div>
      )}
    </section>
  );
});

/**
 * Sidebar is the list at the left: each repository with its plans. The search
 * takes the place of them, and finds the plans of all repositories, also those
 * that the groups do not have. On a narrow screen it lies over the page.
 */
export function Sidebar({ hidden, projects, repository, folded, day, onHome, onOpen, onFold, top, bottom }: Props) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const names = projects.length > 1 ? namesOf(projects.map((p) => p.repository)) : [""];
  const found = query.trim() ? projects.flatMap((p, i) => searchPlans(p.plans ?? [], query).map((plan) => ({ plan, name: names[i], project: p }))) : null;

  /** openFound opens a plan of the search, which ends; its row goes, so the field takes the focus. */
  function openFound({ plan, project }: NonNullable<typeof found>[number]) {
    setQuery("");
    search.current?.focus();
    onOpen(project.repository, plan.short_id);
  }

  function keyDown(e: KeyboardEvent) {
    if (e.key === "Escape") setQuery("");
    if (e.key === "Enter" && !e.nativeEvent.isComposing && found?.length) openFound(found[0]);
  }

  return (
    <div hidden={hidden} className="flex w-58 flex-none flex-col border-r bg-sidebar phone:absolute phone:inset-0 phone:z-10 phone:w-full phone:border-0">
      <div className="flex flex-col gap-2 px-2.5 pt-3 pb-1">
        {top}
        <Input ref={search} type="search" className="h-7" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={keyDown} placeholder="Find a plan" aria-label="Find a plan" />
      </div>
      {/* relative: an sr-only text is absolute, and without it would make the window scroll. */}
      <nav aria-label="Plans" className="relative min-h-0 flex-1 overflow-y-auto px-2.5 pt-1 pb-3">
        {found ? (
          <section aria-label="Found">
            <h2 className={cn(heading, "mt-1 text-muted-foreground")} role="status">
              {found.length === 1 ? "1 plan found" : `${found.length || "No"} plans found`}
            </h2>
            {found.map((one) => (
              <Row key={`${one.project.repository} ${one.plan.short_id}`} title={one.plan.title} chosen={one.project.repository === repository && one.plan.short_id === one.project.current?.short_id} onOpen={() => openFound(one)}>
                {one.name && <span className="max-w-1/3 shrink-0 truncate text-xs text-muted-foreground">{`${one.name} `}</span>}
                <span className={quiet}>{stateWord(one.plan)}</span>
              </Row>
            ))}
          </section>
        ) : (
          projects.map((p, i) => <ProjectPlans key={p.repository} project={p} name={names[i]} shown={p.repository === repository} folded={folded.includes(p.repository)} day={day} onHome={onHome} onOpen={onOpen} onFold={onFold} />)
        )}
      </nav>
      {bottom}
    </div>
  );
}
