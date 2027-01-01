// Who looks at the service: the window, and each other client that joins.

/** Shown is an open plan; clone is the same for all worktrees of a clone. */
interface Shown {
  dir: string;
  clone: string;
  plan: string;
}

export interface Client {
  focused: boolean;
  /** The repository that it shows, "" before the first. */
  repository: string;
  plan: Shown | null;
}

/** Clients knows what each client shows. What a client opened stays open when it goes (ADR 0128). */
export class Clients {
  private readonly all = new Set<Client>();

  join(focused: boolean): Client {
    const client: Client = { focused, repository: "", plan: null };
    this.all.add(client);
    return client;
  }

  leave(client: Client): void {
    this.all.delete(client);
  }

  /** watched says whether a client with the focus shows the repository. */
  watched(dir: string): boolean {
    return [...this.all].some((client) => client.focused && client.repository === dir);
  }

  /** show has the client show a repository. A plan of another one is not open any more. */
  show(client: Client, dir: string): void {
    client.repository = dir;
    if (client.plan?.dir !== dir) client.plan = null;
  }

  /**
   * showPlan has the client show a plan, or with null none, and returns the
   * plan of the same repository that no client shows after it, or null.
   */
  showPlan(client: Client, dir: string, plan: Shown | null): Shown | null {
    const left = client.plan;
    client.plan = plan;
    if (left?.dir !== dir) return null;
    return [...this.all].some((other) => other.plan?.clone === left.clone && other.plan.plan === left.plan) ? null : left;
  }
}
