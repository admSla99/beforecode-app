import { useMemo, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { waitingIn } from "@/lib/plans";
import type { ProjectState } from "@/lib/project";
import { thingsWait } from "./Sidebar";

interface Props {
  /** The computer of the app, in the browser of a device. */
  computer?: string;
  projects: readonly ProjectState[];
  /** The day of today: how long a done plan shows goes by it. */
  day: string;
  /** Whether the list is on the screen. */
  open: boolean;
  onList: () => void;
  /** Gets the button of the list, to give it the focus. */
  button: RefObject<HTMLButtonElement | null>;
  /** The menu with the name of the repository on the screen. */
  children: ReactNode;
}

/** TopBar is above all else on a narrow screen: the button for the list, with how many things wait in all repositories, the repository on the screen, and the computer. */
export function TopBar({ computer, projects, day, open, onList, button, children }: Props) {
  const waiting = useMemo(() => projects.reduce((n, project) => n + waitingIn(project, new Date(day)), 0), [projects, day]);
  return (
    <header className="relative z-20 flex flex-none items-center gap-1 border-b bg-sidebar px-2 py-1">
      <Button ref={button} variant="ghost" className="px-3" aria-expanded={open} onClick={onList}>
        <svg width="18" height="14" viewBox="0 0 18 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d={open ? "M3.500 1.500l11 11M14.500 1.500l-11 11" : "M1.500 2h15M1.500 7h15M1.500 12h15"} />
        </svg>
        <span className="sr-only">Repositories and plans</span> {thingsWait(waiting)}
      </Button>
      <div className="min-w-0 flex-1">{children}</div>
      {computer && (
        <span className="max-w-1/3 shrink-0 truncate px-2 text-xs text-muted-foreground">
          <span className="sr-only">Computer</span> {computer}
        </span>
      )}
    </header>
  );
}
