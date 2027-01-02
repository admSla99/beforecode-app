// The state of the window and what changes it. The view (App.tsx) only shows
// it; the calls and events of the main process come in as a Backend. What
// belongs to one repository is in its Project.
import { eventNames, type Bridge, type Calls, type Events } from "@shared/api";
import type { UpdateBridge, UpdateState } from "@shared/update";
import { errorText } from "./action";
import { readFolded, writeFolded } from "./folded";
import { Project, type ProjectState } from "./project";

export interface State {
  /** The repository on the screen, "" without one. */
  repository: string;
  /** All that are in the list, in its order. */
  projects: readonly ProjectState[];
  /** Those whose plans are folded. */
  folded: readonly string[];
  /** Why no repository could be added. */
  error: string;
  /** Set once the start knows whether there is a repository to open. */
  ready: boolean;
  now: Date;
  /** Where an update of the app is. */
  update: UpdateState | null;
}

interface Backend {
  service: Calls;
  on: Bridge["on"];
  /** Without it the window says nothing about updates. */
  updates?: UpdateBridge;
}

/** AppStore holds the state; useSyncExternalStore reads it. */
export class AppStore {
  private readonly service: Calls;
  private readonly on: Bridge["on"];
  private readonly updates?: UpdateBridge;
  private readonly listeners = new Set<() => void>();
  private projects: Project[] = [];
  /** The app takes the window to have the focus until it says otherwise. */
  private focused = true;
  private state: State = { repository: "", projects: [], folded: readFolded(), error: "", ready: false, now: new Date(), update: null };

  constructor({ service, on, updates }: Backend) {
    this.service = service;
    this.on = on;
    this.updates = updates;
  }

  readonly getState = (): State => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(change: Partial<State>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  /** project is that of a folder in the list. */
  readonly project = (dir: string): Project | undefined => this.projects.find((one) => one.dir === dir);

  /** start follows the events and opens the repositories of the list; the result ends the first. */
  start(): () => void {
    const ends = eventNames.map((name) =>
      this.on(name, (data) => {
        if (name === "repositories") return this.follow(data as Events["repositories"]);
        const hear = this.project(data.repository)?.hear[name] as ((event: typeof data) => void) | undefined;
        hear?.(data);
      }),
    );
    const clock = setInterval(() => this.set({ now: new Date() }), 5000);
    if (this.updates) ends.push(this.followUpdate(this.updates));
    void this.openAll();
    return () => {
      clearInterval(clock);
      ends.forEach((end) => end());
    };
  }

  /**
   * followUpdate shows where an update of the app is. It reads what was known
   * before the window listened; a state told meanwhile is newer. The result
   * ends it.
   */
  private followUpdate(updates: UpdateBridge): () => void {
    const end = updates.on((update) => this.set({ update }));
    void updates.Update().then((update) => this.state.update ?? this.set({ update }));
    return end;
  }

  readonly installUpdate = () => void this.updates?.InstallUpdate();
  readonly restartToUpdate = () => void this.updates?.RestartToUpdate();

  /** openAll opens the one that was on the screen first, and the others beside it. */
  private async openAll(): Promise<void> {
    try {
      const dirs = await this.service.Repositories();
      const last = (await this.service.LastRepository()) || (dirs[0] ?? "");
      // The last one is not in the list when it did not open.
      this.projects = (last && !dirs.includes(last) ? [last, ...dirs] : dirs).map((dir) => this.make(dir));
      this.show(last);
      const first = this.project(last)?.open();
      for (const one of this.projects) if (one.dir !== last) void one.open();
      await first;
    } catch (e) {
      this.set({ error: errorText(e) });
    }
    this.set({ ready: true });
  }

  private make(dir: string): Project {
    return new Project(
      dir,
      this.service,
      () => this.state.repository === dir && !!this.project(dir),
      () => this.listed(),
      async (opened) => void (await this.service.RememberRepository(opened)),
    );
  }

  private listed(): void {
    this.set({ projects: this.projects.map((one) => one.state) });
  }

  private show(repository: string): void {
    this.set({ repository, error: "", projects: this.projects.map((one) => one.state) });
  }

  /** rejoin is for a client whose events were interrupted: the app knows nothing of it any more, and it may have missed some. */
  readonly rejoin = async (): Promise<void> => {
    void this.service.SetFocused(this.focused);
    const dirs = await this.service.Repositories().catch(() => null);
    if (!dirs) return; // the connection is gone again
    for (const { dir } of this.projects) if (!dirs.includes(dir)) this.drop(dir);
    const known = this.projects;
    this.add(dirs);
    if (!this.state.repository && dirs[0]) this.select(dirs[0]);
    await Promise.all(known.map((one) => one.rejoin()));
  };

  /** follow takes over that another client changed the list. The window knows of its own changes already. */
  private follow({ repository, repositories }: Events["repositories"]): void {
    if (!repositories.includes(repository)) this.drop(repository);
    this.add(repositories);
    if (!this.state.repository && repositories[0]) this.select(repositories[0]);
  }

  /** add opens those that are not in the list yet, at their places. */
  private add(dirs: string[]): void {
    const added = dirs.filter((dir) => !this.project(dir)).map((dir) => this.make(dir));
    if (!added.length) return;
    const place = (one: Project) => dirs.indexOf(one.dir);
    this.projects = [...this.projects, ...added].toSorted((a, b) => place(a) - place(b));
    this.listed();
    for (const one of added) void one.open();
  }

  setFocused(focused: boolean): void {
    this.focused = focused;
    void this.service.SetFocused(focused);
  }

  /** select shows a repository of the list as it was left. */
  readonly select = (dir: string): void => {
    const project = this.project(dir);
    if (!project || dir === this.state.repository) return;
    this.show(dir);
    void project.enter();
  };

  /** home shows the conversation with the First mate of a repository. */
  readonly home = (dir: string): void => {
    this.select(dir);
    void this.project(dir)?.back();
  };

  /** openPlan shows a plan of a repository; it is there, or refused, when this ends. */
  readonly openPlan = async (dir: string, id: string): Promise<void> => {
    this.select(dir);
    await this.project(dir)?.openPlan(id);
  };

  /** choose adds a folder to the list, above the others, and shows it. */
  readonly choose = async (): Promise<void> => {
    try {
      const dir = await this.service.ChooseRepository();
      if (!dir) return;
      if (this.project(dir)) return this.select(dir);
      const project = this.make(dir);
      this.projects = [project, ...this.projects];
      this.show(dir);
      await project.open();
    } catch (e) {
      this.set({ error: errorText(e) });
    }
  };

  /** remove takes a repository out of the list, and shows the next one. Nothing on the disk changes. */
  readonly remove = async (dir: string): Promise<void> => {
    await this.service.CloseRepository(dir);
    this.drop(dir);
  };

  /** drop takes a repository out of what is shown. */
  private drop(dir: string): void {
    const at = this.projects.findIndex((one) => one.dir === dir);
    if (at < 0) return;
    this.projects[at].leave();
    this.projects = this.projects.filter((one) => one.dir !== dir);
    this.fold(dir, false);
    if (this.state.repository !== dir) return this.listed();
    const next = this.projects[Math.min(at, this.projects.length - 1)];
    this.show(next?.dir ?? "");
    void next?.enter();
  }

  /** fold hides or shows the plans of a repository, also after a restart. */
  readonly fold = (dir: string, folded: boolean): void => {
    const others = this.state.folded.filter((one) => one !== dir);
    this.set({ folded: folded ? [...others, dir] : others });
    writeFolded(this.state.folded);
  };

  readonly quit = () => this.service.Quit();
}
