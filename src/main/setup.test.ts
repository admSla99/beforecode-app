import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../test/fake";
import { commitPlans } from "../../test/plansRef";
import { clone, git, plainEnvironment } from "../../test/repository";
import { newService } from "../../test/service";
import { config, draft, short, solo } from "../../test/solo";
import { Bfc } from "./bfc";
import { encodeIntent } from "./plans/format";
import { PlanReader } from "./plans/reader";
import { PlanWriter } from "./plans/writer";
import { prepare, setUp } from "./setup";

beforeAll(() => plainEnvironment(tempDir()));

const ref = "refs/beforecode/plans";
const file = ".beforecode/config.yaml";
const refspec = "+refs/beforecode/*:refs/beforecode-remote/*";

/** bare is a remote, and Ana's clone of it with one commit. */
async function team() {
  const parent = tempDir();
  const remote = join(parent, "remote.git");
  await git(parent, "init", "-q", "--bare", "-b", "main", remote);
  const ana = await clone(remote, parent, "Ana");
  await git(ana, "checkout", "-q", "-b", "main");
  await git(ana, "commit", "-q", "--allow-empty", "-m", "Start");
  await git(ana, "push", "-q", "origin", "main");
  return { remote, ana, join: (name: string) => clone(remote, parent, name) };
}

/** state is all that a start must leave alone. */
const state = async (dir: string) => [await git(dir, "for-each-ref", "refs/heads", "refs/remotes"), await git(dir, "ls-files", "--stage"), await git(dir, "rev-parse", "HEAD")];

describe("a repository without plans", () => {
  it("says that it has none and where they would go, and writes nothing for it", async () => {
    const { ana } = await team();
    expect(await prepare(ana)).toEqual({ config: false, remote: "origin", error: "" });
    expect(existsSync(join(ana, ".beforecode"))).toBe(false);
    expect(await git(ana, "for-each-ref", "refs/beforecode", "refs/beforecode-remote")).toBe("");

    const alone = tempDir();
    await git(alone, "init", "-q", "-b", "main");
    expect(await prepare(alone)).toEqual({ config: false, remote: "", error: "" });
    await git(ana, "remote", "rename", "origin", "upstream");
    expect(await prepare(ana)).toMatchObject({ remote: "upstream" });
  });

  it.each([[true, 0], [false, 1]])("starts with the settings of the developer, alone: %s", async (alone, approvals) => {
    const { ana, remote, join: joins } = await team();
    const before = await state(ana);
    const { service } = newService({ bfc: new Bfc({}) });
    await service.SetUp(ana, alone);
    const text = readFileSync(join(ana, file), "utf8");
    expect(text).toContain(`required_approvals: ${approvals}\n`);
    expect(text).toContain('enabled: true\n  # The git remote that receives refs/beforecode/plans.\n  remote: "origin"\n');
    expect(await state(ana)).toEqual(before);
    expect(await git(ana, "status", "--porcelain")).toBe("?? .beforecode/");
    expect(await git(ana, "show", `${ref}:format-version`)).toBe("2");
    expect(await git(ana, "config", "--get-all", "remote.origin.fetch")).toBe(`+refs/heads/*:refs/remotes/origin/*\n${refspec}`);
    expect(await git(remote, "rev-parse", ref)).toBe(await git(ana, "rev-parse", ref));
    expect(await prepare(ana)).toBeNull();

    // Its first plan reaches a colleague, whose clone takes it when it opens.
    const writer = new PlanWriter(new PlanReader());
    const made = await writer.create(ana, encodeIntent("Export", [], "Text."));
    expect(await service.SyncNow(ana)).toMatchObject({ ok: true, error: "" });
    const ben = await joins("Ben");
    expect(await service.Prepare(ben)).toBeNull();
    expect((await service.Plans(ben)).map((plan) => plan.short_id)).toEqual([made]);
    expect(await git(ben, "config", "--get-all", "remote.origin.fetch")).toContain(refspec);
    expect(existsSync(join(ben, ".beforecode"))).toBe(false);
  });

  it("without a remote keeps its plans in the clone", async () => {
    const dir = tempDir();
    await git(dir, "init", "-q", "-b", "main"); // no commit yet
    await git(dir, "config", "user.name", "Ana");
    await git(dir, "config", "user.email", "ana@example.com");
    const { service } = newService({ bfc: new Bfc({}) });
    await service.SetUp(dir, true);
    expect(await service.Plans(dir)).toEqual([]);
    expect(await service.SyncNow(dir)).toMatchObject({ ok: true, local: true, error: "" });
    expect(readFileSync(join(dir, file), "utf8")).toContain("enabled: false\n");
  });

  it("keeps a config that is there, and refuses one whose remote is not", async () => {
    const { ana } = await team();
    const text = config("rigor: careful\n");
    const dir = await solo([]);
    writeFileSync(join(dir, file), text);
    expect(await prepare(dir)).toEqual({ config: true, remote: "", error: "" });
    await setUp(dir, true);
    expect(readFileSync(join(dir, file), "utf8")).toBe(text);
    expect(await prepare(dir)).toBeNull();

    await git(ana, "remote", "rename", "origin", "other");
    writeFileSync(join(dir, file), text.replace("enabled: false", "enabled: true\n  remote: origin"));
    await git(dir, "update-ref", "-d", ref);
    for (const call of [() => prepare(dir), () => setUp(dir, false)]) await expect(call()).rejects.toThrow('names the git remote "origin", which this clone does not have');
    expect(await git(dir, "for-each-ref", "refs/beforecode")).toBe("");
  });

  it("does not start while its remote does not answer, for it may have plans", async () => {
    const { ana, remote } = await team();
    await git(ana, "remote", "set-url", "origin", `${remote}-gone`);
    expect(await prepare(ana)).toMatchObject({ remote: "origin", error: expect.stringContaining("cannot fetch from origin") as string });
    await expect(setUp(ana, false)).rejects.toThrow("cannot fetch from origin");
    expect(existsSync(join(ana, ".beforecode"))).toBe(false);
    expect(await git(ana, "for-each-ref", "refs/beforecode")).toBe("");
  });

  it("joins when somebody started meanwhile, and takes no format that it does not know", async () => {
    const { ana, remote, join: joins } = await team();
    const ben = await joins("Ben");
    expect(await prepare(ben)).not.toBeNull();
    await setUp(ana, false);
    await commitPlans(ana, draft(1), 1_763_500_000);
    await git(ana, "push", "-q", "origin", `${ref}:${ref}`);
    await setUp(ben, true);
    expect(existsSync(join(ben, ".beforecode"))).toBe(false);
    expect((await new PlanReader().list(ben)).map((plan) => plan.short_id)).toEqual([short(1)]);

    await commitPlans(remote, { "format-version": "3\n" }, 1_763_500_001);
    const cy = await joins("Cy");
    expect(await prepare(cy)).toMatchObject({ error: expect.stringContaining("newer than this app writes") as string });
    expect(await git(cy, "for-each-ref", "refs/beforecode")).toBe("");
  });

  it("is no folder without git", async () => {
    await expect(prepare(tempDir())).rejects.toThrow(/^not a git repository/);
    await expect(setUp(tempDir(), true)).rejects.toThrow(/^not a git repository/);
  });
});
