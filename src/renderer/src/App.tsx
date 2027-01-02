import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { on, Service } from "@/lib/api";
import { AppStore } from "@/lib/app";
import { useBack } from "@/lib/back";
import { isChanged } from "@/lib/edit";
import { noConnection, type Web } from "@/lib/web";
import { atWork, type ProjectState } from "@/lib/project";
import { narrow, touch, useMedia } from "@/lib/screen";
import { dirOf, namesOf } from "@shared/names";
import { ErrorMessage } from "@/views/ErrorMessage";
import { ProjectPage } from "@/views/ProjectPage";
import { Notifications } from "@/views/Notifications";
import { RepositoryMenu } from "@/views/RepositoryMenu";
import { Sidebar } from "@/views/Sidebar";
import { PhoneSheet } from "@/views/PhoneSheet";
import { Start } from "@/views/Start";
import { TopBar } from "@/views/TopBar";
import { UpdateBar } from "@/views/UpdateBar";

/** askOf is what the developer is asked before a repository goes out of the list, "" for nothing. */
function askOf(project: ProjectState): string {
  const works = atWork(project) ? "Something works in this repository. It goes on, but you hear nothing of it until you add the repository again." : "";
  const typed = Object.values(project.edits).some(isChanged) ? "The changes of a document that you did not save are lost." : "";
  return [works, typed].filter(Boolean).join(" ");
}

const never = () => () => {};

/**
 * App is the window: the repositories with their plans at the left, and the
 * page of one of them beside. A narrow screen has a bar at the top, and the list
 * over the page while it is open (ADR 0134). With web it is in the browser of a
 * paired device, which does not change the list or end the app, and whose back
 * closes the list, then the session of a crewmate, then the plan.
 */
export function App({ web }: { web?: Pick<Web, "onBack" | "computer" | "unsaved" | "subscribe" | "wanted" | "want" | "notifications"> }) {
  const [app] = useState(() => new AppStore({ service: Service, on, updates: window.updates }));
  const s = useSyncExternalStore(app.subscribe, app.getState);
  const [phone, setPhone] = useState(false);

  useEffect(() => {
    const stop = app.start();
    const focus = () => app.setFocused(true);
    const blur = () => app.setFocused(false);
    const back = web?.onBack(() => void app.rejoin());
    // A phone that is locked or shows another app only says that the page is hidden.
    const turned = () => app.setFocused(document.visibilityState !== "hidden" && (document.hasFocus() || !!window.matchMedia?.(touch).matches));
    if (web) {
      turned(); // the app does not know before
      document.addEventListener("visibilitychange", turned);
      web.unsaved = () => app.getState().projects.some((one) => Object.values(one.edits).some(isChanged));
    }
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    return () => {
      stop();
      back?.();
      document.removeEventListener("visibilitychange", turned);
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    };
  }, [app, web]);

  const slim = useMedia(narrow);
  const [listed, setListed] = useState(false);
  const list = slim && listed;
  /** How many plans are on their way: each has its place in the history already. */
  const [opening, setOpening] = useState(0);
  const lister = useRef<HTMLButtonElement>(null);
  const closeList = useCallback(() => {
    lister.current?.focus(); // what had the focus goes
    setListed(false);
  }, []);
  const home = useCallback(
    (repository: string) => {
      closeList();
      web?.want(null); // the developer goes elsewhere
      app.home(repository);
    },
    [app, web, closeList],
  );
  const openPlan = useCallback(
    (repository: string, id: string) => {
      closeList();
      web?.want(null);
      setOpening((n) => n + 1);
      void app.openPlan(repository, id).finally(() => setOpening((n) => n - 1));
    },
    [app, web, closeList],
  );

  // What a notification is about. A phone that wakes up may have no connection yet: then it opens when that is back.
  const target = useSyncExternalStore(web?.subscribe ?? never, () => web?.wanted() ?? null);
  useEffect(() => {
    if (!web || !target || !s.ready) return;
    const follow = async () => {
      const dir = dirOf(app.getState().projects.map((one) => one.repository), target.repository);
      if (!dir) return web.want(null);
      setListed(false);
      app.project(dir)?.closeCrewmate();
      if (target.plan) {
        setOpening((n) => n + 1);
        await app.openPlan(dir, target.plan).finally(() => setOpening((n) => n - 1));
      } else app.home(dir);
      if (web.wanted() === target && app.project(dir)?.state.error !== noConnection) web.want(null);
    };
    void follow();
    return web.onBack(() => void follow());
  }, [app, web, target, s.ready]);
  const open = s.projects.find((one) => one.repository === s.repository);
  // What lies over the conversation, the lowest first, and what closes it.
  const over = [
    (opening > 0 || open?.current) && (() => app.home(s.repository)),
    open?.crewmate && (() => app.project(s.repository)?.closeCrewmate()),
    list && closeList,
  ].filter((close) => !!close);
  useBack(!!web, over.length, (left) => over.slice(left).forEach((close) => close()));
  useEffect(() => {
    if (!list) return;
    const escape = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && closeList();
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [list, closeList]);

  // A page is made when its repository is shown for the first time, and then stays.
  const visited = useRef(new Set<string>());
  visited.current.add(s.repository);

  const update = <UpdateBar update={s.update} onInstall={app.installUpdate} onRestart={app.restartToUpdate} />;
  const at = s.projects.findIndex((one) => one.repository === s.repository);
  if (at < 0) {
    return (
      <main className="flex min-h-0 flex-1 flex-col">
        {s.ready && web && (
          <Start title="No repository is in the list">
            <p>Add one in BeforeCode on the computer. It shows here at once.</p>
            {s.error && <ErrorMessage message={s.error} className="mt-3 text-sm" />}
          </Start>
        )}
        {s.ready && !web && (
          <Start
            title="Open a repository to begin"
            action={
              <Button variant="default" onClick={() => void app.choose()}>
                Open repository…
              </Button>
            }
          >
            <p>BeforeCode keeps its plans inside the repository. Open a folder that is a clone of one.</p>
            {s.error && <ErrorMessage message={s.error} className="mt-3 text-sm" />}
          </Start>
        )}
        <div className="mx-auto w-full max-w-sm">{update}</div>
      </main>
    );
  }

  const shown = s.projects[at];
  const project = app.project(s.repository)!;
  const day = s.now.toDateString();
  const menu = (
    <RepositoryMenu
      repository={s.repository}
      name={namesOf(s.projects.map((one) => one.repository))[at]}
      alone={shown.inbox?.work.alone ?? false}
      lastSync={shown.lastSync}
      now={s.now}
      ask={askOf(shown)}
      onRemove={web ? undefined : () => app.remove(s.repository)}
      onChoose={web ? undefined : app.choose}
      onSync={project.refresh}
      onPhone={web ? undefined : async () => setPhone(true)}
      notifications={slim && web && <Notifications of={web.notifications} />}
      onQuit={web ? undefined : app.quit}
    />
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {slim && (
        <TopBar computer={web?.computer} projects={s.projects} day={day} open={list} onList={() => (list ? closeList() : setListed(true))} button={lister}>
          {menu}
        </TopBar>
      )}
      <div className="relative flex min-h-0 flex-1">
        <Sidebar hidden={slim && !list} projects={s.projects} repository={s.repository} folded={s.folded} day={day} onHome={home} onOpen={openPlan} onFold={app.fold} top={!slim && menu} bottom={update} />
        <div className="contents" inert={list}>
          {s.projects
            .filter((one) => visited.current.has(one.repository))
            .map((one) => (
              <ProjectPage key={one.repository} app={app.project(one.repository)!} s={one} now={s.now} shown={one === shown} error={s.error} onChoose={web ? undefined : app.choose} />
            ))}
        </div>
      </div>
      {phone && <PhoneSheet service={Service} now={s.now} onClose={() => setPhone(false)} />}
    </div>
  );
}
