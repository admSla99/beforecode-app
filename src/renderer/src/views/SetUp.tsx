import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useAction } from "@/lib/action";
import type { Setup } from "@shared/types";
import { ErrorMessage } from "./ErrorMessage";
import { nameOf } from "./RepositoryMenu";
import { Start } from "./Start";

/**
 * SetUp is a repository without plans: the developer starts BeforeCode there,
 * alone or with a team. It says what the press writes. With a config in place
 * there is nothing to choose, and a remote that cannot be asked may have plans,
 * so nothing starts before it answers.
 */
export function SetUp({ repository, setup, other, onStart, onRetry }: { repository: string; setup: Setup; other: ReactNode; onStart: (alone: boolean) => Promise<void>; onRetry: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const { config, remote } = setup;
  if (setup.error) {
    return (
      <Start
        title="The remote did not answer"
        action={
          <div className="flex gap-2">
            <Button variant="default" disabled={busy} onClick={() => void run(onRetry)}>
              Try again
            </Button>
            {other}
          </div>
        }
      >
        <ErrorMessage message={setup.error} className="text-sm" />
        <p className="mt-3">There are no plans in this clone, but {remote} may have some.</p>
      </Start>
    );
  }
  return (
    <Start
      title={`Start BeforeCode in ${nameOf(repository)}?`}
      action={
        <div className="flex flex-wrap justify-center gap-2">
          {config ? (
            <Button variant="default" disabled={busy} onClick={() => void run(() => onStart(false))}>
              Start
            </Button>
          ) : (
            <>
              <Button variant="default" disabled={busy} onClick={() => void run(() => onStart(true))}>
                I work alone
              </Button>
              <Button disabled={busy} onClick={() => void run(() => onStart(false))}>
                With a team
              </Button>
            </>
          )}
          {other}
        </div>
      }
    >
      <p>This repository has no plans yet. {remote ? `They will be shared through the remote ${remote}, outside of your branches.` : "It has no remote, so they will stay in this clone."}</p>
      {!config && (
        <>
          <p className="mt-2">Alone you approve your own plans; in a team somebody else does.</p>
          <p className="mt-2">
            This writes the file <code>.beforecode/config.yaml</code>. Commit it, so that every clone has the same settings.
          </p>
        </>
      )}
      {error && <ErrorMessage message={error} className="mt-3 text-sm" />}
    </Start>
  );
}
