import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer, get, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { callNames, type Bridge } from "../src/shared/api";
import { commitPlans, random, ulids } from "../test/plansRef";
import { buildFakeClaude, git, newProject, plainEnvironment, planMD } from "../test/repository";
import { by as beside, approve, personal, submit, plan as newPlan, shown as shownIn } from "../test/terminal";
import { appDir, configDir, removeDirs, start, startAgain, tempDir } from "./start";

declare global {
  interface Window {
    bfc: Bridge;
  }
}

test.beforeAll(() => plainEnvironment(tempDir()));

test.afterAll(removeDirs);

let app: ElectronApplication | undefined;
test.afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
});

/**
 * quit ends the app as Quit does, and waits until its process has ended. The "close" event of Playwright comes later: it waits
 * for pipes that Playwright gave the app, and a runner that goes on may hold
 * them.
 */
async function quit(how = () => app!.evaluate(({ app }) => app.quit())): Promise<void> {
  const main = app!.process();
  const ended = new Promise<void>((resolve) => main.once("exit", () => resolve()));
  await how().catch(() => {}); // it may end before it answers
  const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the app did not end within 30 s")), 30_000).unref());
  await Promise.race([ended, late]);
  app = undefined;
}

// AC-6: the window is isolated from Node and Electron and runs under the
// policy.
test("the window has the typed calls and nothing of Node or Electron", async () => {
  const started = await start(tempDir());
  app = started.app;
  const { page } = started;
  await expect(page.getByRole("heading", { name: "Open a repository to begin" })).toBeVisible();
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents as unknown as { getLastWebPreferences(): Record<string, unknown> };
    const { contextIsolation, sandbox, nodeIntegration } = contents.getLastWebPreferences();
    return { contextIsolation, sandbox, nodeIntegration };
  });
  expect(prefs).toEqual({ contextIsolation: true, sandbox: true, nodeIntegration: false });

  const seen = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown> & { bfc: { calls: object } };
    return { globals: ["require", "process", "module", "Buffer", "electron", "ipcRenderer"].filter((n) => w[n] !== undefined), bridge: Object.keys(w.bfc).sort(), calls: Object.keys(w.bfc.calls).sort() };
  });
  expect(seen).toEqual({ globals: [], bridge: ["calls", "on"], calls: [...callNames].sort() });

  // The policy refuses an inline script and a javascript: link.
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = "window.ran = true";
    const link = document.createElement("a");
    link.href = "javascript:void(window.ran = true)";
    document.body.append(script, link);
    link.click();
  });
  // Neither a link nor window.open leaves the page or opens a window.
  const url = page.url();
  await page.evaluate(() => {
    window.open("about:blank");
    window.location.href = "file:///";
  });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => "ran" in window)).toBe(false);
  expect(page.url()).toBe(url);
  expect(app.windows()).toHaveLength(1);
});

const hostile = planMD.replace(
  "Cards fail.",
  `Cards fail. See [the docs](https://example.com/docs).

[Run it](javascript:window.ran=true) <a href="javascript:window.ran=true">raw link</a>

<script>window.ran = true</script>

<img src="x" onerror="window.ran = true">`,
);

// AC-3, AC-4, AC-6, AC-7: from the settings of the old app to a review.
test("reviews a plan in the repository chosen in the old app", async () => {
  test.setTimeout(120_000);
  const [home, parent] = [tempDir(), tempDir()];
  const { remote, ana, short } = await newProject(parent, hostile);
  const settings = join(appDir(home), "settings.json");
  mkdirSync(appDir(home), { recursive: true });
  writeFileSync(settings, JSON.stringify({ repository: ana, tasks_pane_hidden: true }, null, 2));

  const started = await start(home);
  app = started.app;
  const { page } = started;
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  // The repository is that of the settings; the menu names its folder.
  const list = page.getByRole("navigation", { name: "Plans" });
  await expect(list.getByRole("region", { name: "Waits for you" }).getByRole("button", { name: "Payments" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message to the First mate" })).toBeVisible();
  await page.getByRole("button", { name: "Ana", exact: true }).click();
  const menu = page.getByRole("group", { name: "Repository" });
  await expect(menu.getByText(ana)).toBeVisible();
  await expect(menu.getByRole("status")).toHaveText(/^synced/i);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await list.getByRole("button", { name: "Payments" }).click();
  const article = page.locator("article");
  await expect(article.getByRole("heading", { name: "Context" })).toBeVisible();
  // Nothing of the plan runs; raw HTML is text.
  await expect(article).toContainText('<img src="x" onerror="window.ran = true">');
  await article.getByText("Run it").click();
  await article.getByText("raw link").click();
  await expect(article.locator("img, script, a[href^=javascript]")).toHaveCount(0);
  expect(await page.evaluate(() => "ran" in window)).toBe(false);

  // Links open in the system browser, here a stand-in.
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  await article.getByRole("link", { name: "the docs" }).click();
  await expect.poll(() => app!.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(["https://example.com/docs"]);

  // A comment on a criterion reaches bfc and the document counts it.
  const criterion = article.locator("#AC-1");
  await criterion.hover();
  await criterion.getByRole("button", { name: "Comment on this" }).click();
  const discussion = page.getByRole("region", { name: "Discussion" });
  await discussion.getByRole("textbox", { name: "Comment" }).fill("Which **cards**?");
  await discussion.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(discussion.locator(".message")).toContainText("Which cards?");
  await expect(criterion.locator(".msg-count")).toHaveText("1");

  // A refusal shows its reason and nothing before it.
  await discussion.getByRole("textbox", { name: "Comment" }).fill("?");
  await discussion.getByRole("textbox", { name: "Ask" }).fill("bob");
  await discussion.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(discussion.getByRole("alert")).toHaveText('"bob" is neither an email address nor ai');

  // The author submits the draft, which then waits for somebody else.
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText("0 of 1 approvals")).toBeVisible();
  await expect(list.getByRole("region", { name: "Waits for others" }).getByRole("button", { name: "Payments" })).toBeVisible();
  await page.getByRole("button", { name: "Back to the First mate" }).click();
  await expect(list.getByRole("button", { name: "First mate" })).toHaveAttribute("aria-current", "page");
  await expect.poll(() => JSON.parse(readFileSync(settings, "utf8")) as unknown).toEqual({ repository: ana, repositories: [ana] });
  expect(problems).toEqual([]);

  // Closing at once after a write loses neither the write nor its sync.
  const plans = (dir: string) => git(dir, "rev-parse", "refs/beforecode/plans");
  await expect.poll(async () => (await plans(ana)) === (await plans(remote))).toBe(true);
  const before = await plans(ana);
  await page.evaluate(([dir, id]) => void window.bfc.calls.Comment(dir, id, "", "Last words."), [ana, short]);
  await quit();
  expect(await plans(ana)).not.toBe(before);
  expect(await plans(remote)).toBe(await plans(ana));

  // The old app wrote there which bfc it runs; this one runs none.
  expect(existsSync(join(configDir(home), "bfc"))).toBe(false);
});

/**
 * wide are the elements that are wider than their box, so that a part of them is cut off or scrolls sideways. What spins is looked at
 * an eighth of a turn on, where it takes the most room.
 */
const wide = (page: Page) =>
  page.evaluate(() => {
    for (const spin of document.getAnimations()) spin.currentTime = Number(spin.effect?.getComputedTiming().duration) / 8;
    return [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((el) => {
        const { display, textOverflow } = getComputedStyle(el);
        return el.scrollWidth > el.clientWidth + 1 && display !== "inline" && textOverflow !== "ellipsis" && !el.classList.contains("sr-only");
      })
      .map((el) => `${el.tagName} ${el.className}: ${el.scrollWidth} in ${el.clientWidth}`);
  });

// Plan bfc-5gmf AC-6, AC-10, AC-14, AC-15: what jsdom cannot show, because it
// lays nothing out and reads no repository.
test("reads a long conversation and follows a claim, at 900 pixels and from the keyboard", async () => {
  test.setTimeout(120_000);
  const [home, parent] = [tempDir(), tempDir()];
  const { ana, short } = await newProject(parent);
  const config = join(ana, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0"));
  await submit(ana, short);
  await approve(ana, short);
  const log = join(ana, ".git", "beforecode", "firstmate");
  mkdirSync(log, { recursive: true });
  const turn = (_: unknown, i: number) => ({ at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), message: `Message ${i + 1}.`, reply: `Reply ${i + 1}. ${"It goes on. ".repeat((i % 9) * 8)}`, events: [] });
  writeFileSync(join(log, "log.jsonl"), Array.from({ length: 500 }, turn).map((t) => JSON.stringify(t) + "\n").join(""));
  mkdirSync(appDir(home), { recursive: true });
  writeFileSync(join(appDir(home), "settings.json"), JSON.stringify({ repository: ana }));
  // No turn of a First mate starts here: a wake has nothing to continue.
  const started = await start(home);
  app = started.app;
  const { page } = started;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 640));
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(900);

  // AC-6: at its end, 50 drawn, and earlier ones come above what one reads.
  const turns = page.getByRole("log").getByRole("article");
  await expect(turns).toHaveCount(50);
  await expect(page.getByText("Message 500.")).toBeInViewport();
  expect(await wide(page)).toEqual([]);
  const earlier = page.getByRole("button", { name: "Show earlier messages" });
  await earlier.scrollIntoViewIfNeeded();
  const first = page.getByText("Message 451.");
  const before = (await first.boundingBox())!.y;
  await earlier.click();
  await expect(turns).toHaveCount(100);
  expect(Math.abs((await first.boundingBox())!.y - before)).toBeLessThan(2);

  // AC-7, AC-14: the search from the keyboard alone, with a visible focus.
  await page.getByRole("searchbox", { name: "Find a plan" }).focus();
  await page.keyboard.type("paym");
  await page.keyboard.press("Tab");
  const row = page.getByRole("button", { name: /^Payments/ });
  await expect(row).toBeFocused();
  expect(await row.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Payments" })).toBeVisible();

  // AC-10: a claim made in a terminal shows within 10 seconds.
  const tasks = page.getByRole("list", { name: "Tasks" });
  await expect(page.getByRole("group", { name: "Plan phase" }).getByRole("button", { name: "Start work" })).toBeVisible();
  await expect(tasks).toContainText("T-1: Add the client.Open");
  expect(await wide(page)).toEqual([]);
  await page.bringToFront();
  await beside().claim(ana, short, "T-1");
  await expect(tasks).toContainText("Working · you", { timeout: 10_000 });
  // AC-14: selected text is asked about without a mouse, and the box for the
  // question has the focus.
  await page.getByRole("article", { name: "Document" }).focus();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("group", { name: "Ask Claude" }).locator("blockquote")).toContainText("Context");
  await expect(page.getByRole("textbox", { name: "Your question to Claude" })).toBeFocused();
  // AC-14: nothing moves with reduced motion.
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

// Issue #61: a draft is edited without Claude and without a mouse, and shared.
test("edits a draft from the keyboard, and keeps the text that is refused", async () => {
  test.setTimeout(120_000);
  const [home, parent] = [tempDir(), tempDir()];
  const { remote, ana, short } = await newProject(parent);
  mkdirSync(appDir(home), { recursive: true });
  writeFileSync(join(appDir(home), "settings.json"), JSON.stringify({ repository: ana }));
  const started = await start(home);
  app = started.app;
  const { page } = started;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 640));
  await page.getByRole("navigation", { name: "Plans" }).getByRole("button", { name: "Payments" }).press("Enter");
  const begin = page.getByRole("button", { name: "Edit the Plan document" });
  await begin.press("Enter");
  const field = page.getByRole("textbox", { name: "Plan document" });
  await expect(field).toBeFocused();
  expect((await field.boundingBox())!.height).toBeGreaterThan(200);
  expect(await wide(page)).toEqual([]);

  // A problem is named, and what was typed stays.
  await page.keyboard.press("Control+End");
  await page.keyboard.type("- No criterion.");
  const save = async () => {
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Save" })).toBeFocused();
    await page.keyboard.press("Enter");
  };
  await save();
  await expect(page.getByRole("alert")).toContainText('not an acceptance criterion: "- No criterion."');
  await expect(field).toHaveValue(/- No criterion\.$/);

  await field.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.type("- AC-2: A refund is shown.");
  await save();
  await expect(page.locator("article #AC-2")).toContainText("A refund is shown.");
  await expect(begin).toBeFocused();
  // It is shared with the sync that follows.
  await expect.poll(() => git(remote, "log", "-1", "--format=%s", "refs/beforecode/plans")).toBe(`bfc edit ${short}`);
});

/** over are the pairs of texts of the crewmates that lie on each other. */
const over = (page: Page) =>
  page.evaluate(() => {
    const texts = [...document.querySelectorAll<HTMLElement>("section[aria-label=Crewmates] :is(li button > span:not(.sr-only), ul ~ *, div:has(> svg) > span)")];
    const boxes = texts.map((el) => ({ text: el.textContent!, ...el.getBoundingClientRect().toJSON() })) as (DOMRect & { text: string })[];
    return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.width && b.width && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5).map((b) => `${a.text} / ${b.text}`));
  });

// Plan bfc-zveg AC-1, AC-2: only a layout shows that the window itself does not
// scroll beside the conversation and the list of plans.
test("has no scroll bar of its own beside a long conversation and a long list", async () => {
  test.setTimeout(180_000);
  const [home, parent] = [tempDir(), tempDir()];
  const { ana, short } = await newProject(parent);
  const log = join(ana, ".git", "beforecode", "firstmate");
  mkdirSync(log, { recursive: true });
  const turn = (_: unknown, i: number) => ({ at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), message: `Message ${i + 1}.`, reply: `Reply ${i + 1}.`, events: [] });
  writeFileSync(join(log, "log.jsonl"), Array.from({ length: 40 }, turn).map((t) => JSON.stringify(t) + "\n").join(""));
  // A row with an open Question has a text for a screen reader.
  await beside().comment(ana, short, "", "Which one?", ["ana@example.com"]);
  // The other plans in one commit.
  const ulid = ulids(random(1));
  const by = "author:\n  name: Ana\n  email: ana@example.com\nat: 2026-11-16T21:30:00Z\n";
  const files: Record<string, string> = {};
  for (let i = 1; i < 30; i++) {
    const id = ulid();
    files[`plans/${id}/intent.md`] = `---\ntitle: Plan ${i}\nlabels: []\n---\n`;
    files[`plans/${id}/events/${ulid()}.yaml`] = `type: created\nplan: ${id}\n${by}short_id: bfc-${id.slice(-4).toLowerCase()}\n`;
    files[`plans/${id}/messages/${ulid()}.md`] = `---\n${by}to: [ana@example.com]\n---\n\nWhich one?\n`;
  }
  await commitPlans(ana, files, 1_800_000_000);
  mkdirSync(appDir(home), { recursive: true });
  writeFileSync(join(appDir(home), "settings.json"), JSON.stringify({ repository: ana }));
  const started = await start(home);
  app = started.app;
  const { page } = started;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 640));
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(900);
  const list = page.getByRole("navigation", { name: "Plans" });
  await expect(list.getByRole("region", { name: "Waits for you" }).getByRole("button")).toHaveCount(30);
  const talk = page.getByRole("log");
  await expect(talk.getByRole("article")).toHaveCount(40);

  const size = await page.evaluate(() => ({ scroll: document.documentElement.scrollHeight, client: document.documentElement.clientHeight }));
  expect(size.scroll).toBe(size.client);

  // Each of the two still scrolls on its own.
  for (const box of [talk.locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')]"), list]) {
    const moved = await box.evaluate((el) => {
      el.scrollTop = 0;
      el.scrollTop = 100;
      return el.scrollTop;
    });
    expect(moved).toBe(100);
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

// Plan bfc-hpc6 AC-7, AC-9, AC-13, AC-14 and issue #37: the crewmates of two
// plans, laid out and live, with the Runner of the app and a Claude Code that hangs.
test("starts a plan, shows the crewmates of two and follows a session", async () => {
  test.setTimeout(180_000);
  const [home, parent] = [tempDir(), tempDir()];
  const tasks = (list: string) => planMD.replace("- T-1: Add the client.", list);
  const long = "with a longer text, so that it needs two lines and is cut after them";
  const many = [..."345678"].map((n) => `- T-${n}: Build the part ${n} ${long}.\n  after: T-2`).join("\n");
  const { ana, short } = await newProject(parent, tasks(`- T-1: Build the part 1.\n- T-2: Build the part 2 ${long}.\n  after: none\n${many}\n- T-9: Join two.\n  after: T-1, T-2\n- T-10: Join more ${long}.\n  after: T-3, T-8\n- T-11: Go on.\n  after: T-5\n- T-12: Finish.\n  after: T-1, T-9`));
  const name = `fakeclaude-${process.pid}-crew`;
  const claude = await buildFakeClaude(parent, name);
  const config = join(ana, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0").replace("  command: claude\n", `  command: '${claude.replaceAll("\\", "/")}'\n  models: [opus]\n`));
  const other = await newPlan(ana, "Refunds", tasks("- T-1: Add the refund.\n- T-2: Test it.\n- T-3: Write the guide.\n  after: T-1"));
  for (const plan of [short, other]) {
    await submit(ana, plan);
    await approve(ana, plan);
  }
  const crew = join(ana, ".git", "beforecode", "crew");
  const at = () => new Date().toISOString();
  const entry = (kind: string, more: object) => JSON.stringify({ at: at(), kind, ...more }) + "\n";
  const kept = { model: "opus", session: "s-1", sentBack: false, report: null, stopped: "", why: "", helped: false };
  /** crewmate is a Task that the app holds since before it was closed. */
  const crewmate = async (plan: string, task: string, more: object = {}) => {
    const event = await beside().claim(ana, plan, task);
    mkdirSync(join(crew, plan), { recursive: true });
    writeFileSync(join(crew, plan, `${task}.json`), JSON.stringify({ ...kept, claim: event, began: 0, conflict: null, done: null, ...more }));
    writeFileSync(join(crew, plan, `${task}.log`), entry("bfc", { text: "Works with opus.", model: "opus" }) + entry("text", { text: `I read the plan of ${task}.` }));
  };
  await crewmate(short, "T-1");
  appendFileSync(join(crew, short, "T-1.log"), entry("bfc", { text: "Reports done: Built the part 1.", report: { id: "01R", kind: "done", text: "Built the part 1." } }));
  await beside().handoff(ana, short, "T-1", { note: "Built the part 1.", done: true, evidence: async () => ({ checks: [], not_done: [], files: [], no_checks: "none" }) });
  await crewmate(short, "T-4", { stopped: "firstmate" });
  await crewmate(other, "T-1", { stopped: "developer" });
  mkdirSync(appDir(home), { recursive: true });
  const settings = join(appDir(home), "settings.json");
  writeFileSync(settings, JSON.stringify({ repository: ana }));
  // What the session says before it hangs.
  const line = (more: object) => JSON.stringify({ session_id: "s-9", uuid: "00000000-0000-4000-8000-000000000001", ...more }) + "\n";
  const fixture = join(parent, "fixture.jsonl");
  const content = [{ type: "text", text: "I read the plan of T-2." }, { type: "tool_use", id: "t1", name: "Bash", input: { command: `go test ./internal/T-2 -run ${"Long".repeat(30)}` } }];
  writeFileSync(fixture, line({ type: "system", subtype: "init", tools: ["Read"], model: "opus" }) + line({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content } }));
  const env = { FAKECLAUDE_HANG: "1", FAKECLAUDE_FIXTURE: fixture, BFC_WORKTREES: join(parent, "worktrees") };
  const open = async () => {
    const started = await start(home, env);
    app = started.app;
    await started.page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 640));
    await started.page.bringToFront();
    return { page: started.page, panel: started.page.getByRole("region", { name: "Crewmates" }) };
  };
  try {
    let { page, panel } = await open();
    const list = page.getByRole("navigation", { name: "Plans" });
    await list.getByRole("button", { name: /^Payments/ }).click();
    await page.getByRole("group", { name: "Plan phase" }).getByRole("button", { name: "Start work" }).click();
    await expect(page.getByRole("group", { name: "Plan phase" })).toContainText("In progress: T-2 by a crewmate.", { timeout: 30_000 });
    expect(existsSync(join(ana, ".git", "beforecode", "run", "lock"))).toBe(false);
    await page.getByRole("button", { name: "First mate", exact: true }).first().click();
    await expect(panel.getByRole("button", { name: /^1 crewmate at work, 2 stopped/ })).toBeVisible();
    await expect(panel.getByRole("list", { name: "Tasks of Payments" }).getByRole("listitem")).toHaveCount(12);
    await expect(panel.getByRole("list", { name: "Tasks of Refunds" }).getByRole("listitem")).toHaveCount(3);
    expect(await over(page)).toEqual([]);
    expect((await panel.boundingBox())!.height).toBeLessThan(330);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);

    // With the keyboard alone: Enter opens, Escape gives the focus back.
    const node = panel.getByRole("button", { name: /^T-2: Build/ });
    await node.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Crewmate on T-2" });
    await expect(sheet).toContainText("Crewmate on T-2 with opus. At work");
    await expect(sheet.getByText("I read the plan of T-2.")).toBeVisible();
    const text = `Something new ${"and long ".repeat(400)}`;
    const log = join(crew, short, "T-2.log");
    appendFileSync(log, entry("text", { text: `${text}first.` }));
    await expect(sheet.getByText(/first\.$/)).toBeAttached({ timeout: 3000 });
    const session = sheet.getByRole("region", { name: "Session" });
    const fromEnd = () => session.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    expect(await fromEnd()).toBeLessThan(2);
    await session.evaluate((el) => (el.scrollTop = 0));
    appendFileSync(log, entry("text", { text: `${text}second.` }));
    await expect(sheet.getByText(/second\.$/)).toBeAttached({ timeout: 3000 });
    expect(await session.evaluate((el) => el.scrollTop)).toBe(0);
    await sheet.getByText(/^Runs go test/).click();
    await expect(sheet.locator("pre")).toContainText("LongLong");
    expect(await wide(page).then((all) => all.filter((x) => !/overflow-auto/.test(x)))).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(node).toBeFocused();

    // Plan bfc-nkp3 AC-11: words with the keyboard alone. This session never
    // reads them; that it did is written here.
    await node.press("Enter");
    const box = sheet.getByRole("textbox", { name: "Message to this crewmate" });
    await box.focus();
    await page.keyboard.type('Use "tabs"');
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("and $HOME.");
    await page.keyboard.press("Enter");
    await expect(sheet.getByText("You, not read yet")).toBeVisible({ timeout: 1000 });
    await expect(box).toHaveValue("");
    const file = join(crew, short, "T-2.words.json");
    await expect.poll(() => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as object[]) : [])).toHaveLength(1);
    const [words] = JSON.parse(readFileSync(file, "utf8")) as { id: string; by: string; text: string }[];
    expect([words.by, words.text]).toEqual(["developer", 'Use "tabs"\nand $HOME.']);
    appendFileSync(log, entry("words", words));
    writeFileSync(file, "[]");
    await expect(sheet.getByText("You, not read yet")).toBeHidden();
    await expect(sheet.getByText('Use "tabs"')).toHaveCount(1);
    expect(await wide(page).then((all) => all.filter((x) => !/overflow-auto/.test(x)))).toEqual([]);
    await page.keyboard.press("Escape");

    // AC-12: a stopped one waits for the developer, and keeps the panel.
    const stopped = panel.getByRole("button", { name: /^T-4: Build/ });
    await expect(stopped).toContainText("Stopped by the First mate");
    await stopped.press("Enter");
    await expect(page.getByRole("dialog", { name: "Crewmate on T-4" })).toContainText("Its work is kept");
    await page.keyboard.press("Escape");

    // AC-9: a completed Task has its session too.
    await panel.getByRole("button", { name: /^T-1: Build/ }).click();
    const ended = page.getByRole("dialog", { name: "Crewmate on T-1" });
    await expect(ended).toContainText("Done. Its session ended");
    await expect(ended).toContainText("Built the part 1.");
    await expect(ended).toContainText("its work is merged");
    await expect(ended.getByRole("textbox")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await quit();

    // Plan bfc-8dfc AC-15: two plans wait at the limit of the subscription, also
    // after a restart. It is one card and one line with the crewmates; the switch
    // and Resume work with the keyboard.
    const reset = new Date(Date.now() + 90 * 60_000);
    const mark = join(appDir(home), "limit.json");
    writeFileSync(mark, JSON.stringify({ at: Date.now(), resets: reset.getTime(), message: "You've hit your limit" }));
    const { id: ulid } = await shownIn(ana, other);
    writeFileSync(join(crew, other, "plan.json"), JSON.stringify({ plan: ulid, started: "0" }));
    const held = join(crew, other, "T-1.json");
    writeFileSync(held, readFileSync(held, "utf8").replace('"stopped":"developer"', '"stopped":""'));
    // Plan bfc-1716 AC-14: a question has a line of its own under the plans, and
    // its sheet the answer above the session. At its cost limit it names the
    // amount; the app closes it for good.
    const questions = join(crew, "questions");
    mkdirSync(questions, { recursive: true });
    const ask = (id: string, goal: string, more: object, spent: number, reports: object[] = []) => {
      writeFileSync(join(questions, `${id}.json`), JSON.stringify({ ...kept, goal, words: "Look at why CI fails, please.", plan: "", at: at(), last: at(), closed: "", ...more }));
      writeFileSync(join(questions, `${id}.log`), entry("text", { text: `I look into ${id}.` }));
      writeFileSync(join(questions, `${id}.cost.json`), JSON.stringify({ spent, allowed: 0 }));
      writeFileSync(join(questions, `${id}.reports.jsonl`), reports.map((one) => JSON.stringify(one) + "\n").join(""));
    };
    const answer = { id: "01MAPP579FT28BN2MPQHZ8N49R", at: at(), kind: "answer", sure: "high", text: `The cache key has no Go version.\n\n## Evidence\n\n- \`.github/workflows/${"long".repeat(30)}.yml:12\`\n\n## Not checked\n\nThe Mac runner.` };
    ask("crew-ab22", `Find out why the check fails on main ${"with a long sentence ".repeat(6)}.`, { report: answer }, 0.41, [answer]);
    ask("crew-cd34", "Can we drop the old client?", { stopped: "cost", why: "x" }, 5.02);
    personal(ana, "max_cost: 5");
    ({ page, panel } = await open());
    const limit = panel.getByRole("group", { name: "Limit of the Claude subscription" });
    const card = page.getByRole("region", { name: "For you to decide" }).getByRole("group", { name: "Limit of the Claude subscription" });
    // The window names the day too when the reset is tomorrow, as late in the evening.
    const time = await page.evaluate((at) => {
      const date = new Date(at);
      const clock = date.toLocaleTimeString(undefined, { timeStyle: "short" });
      return date.toDateString() === new Date().toDateString() ? clock : `${date.toLocaleDateString(undefined, { dateStyle: "medium" })}, ${clock}`;
    }, reset.toISOString());
    await expect(limit).toContainText(`resets at ${time}`, { timeout: 30_000 });
    await expect(limit).toContainText("2 wait until you resume.");
    await expect(card).toHaveCount(1);
    await expect(panel.getByRole("button", { name: /^2 crewmates queued, 2 stopped, 1 answered/ })).toBeVisible();
    await expect(panel.getByRole("button", { name: /^T-2: Build/ })).toContainText("Queued at the limit");
    expect(await over(page)).toEqual([]);
    expect(await wide(page).then((all) => all.filter((x) => !/overflow-auto/.test(x)))).toEqual([]);
    if (process.env.BFC_SHOTS) await page.screenshot({ path: join(process.env.BFC_SHOTS, "queued.png") });
    const auto = limit.getByRole("switch", { name: "Auto resume" });
    await auto.focus();
    await page.keyboard.press("Space");
    await expect(card).toHaveCount(0);
    await expect(auto).toBeChecked();
    await expect(auto).toBeFocused();
    await expect(limit).toContainText(`Tries again at ${time}`);
    expect(readFileSync(join(ana, ".git", "beforecode", "config.yaml"), "utf8")).toContain("auto_resume");
    await page.keyboard.press("Space");
    await expect(card).toHaveCount(1);

    const asks = panel.getByRole("list", { name: "Questions" });
    await expect(asks.getByRole("listitem")).toHaveCount(2);
    await expect(asks).toContainText("At its cost limit, $5.02 of $5.00");
    const limited = asks.getByRole("button", { name: /^Can we drop/ });
    await limited.press("Enter");
    const more = page.getByRole("dialog", { name: "Crewmate crew-cd34" });
    await expect(more.getByRole("button", { name: "Allow $5.00 more" })).toBeVisible();
    await expect(more.getByRole("textbox")).toHaveCount(0);
    if (process.env.BFC_SHOTS) await page.screenshot({ path: join(process.env.BFC_SHOTS, "limit.png") });
    await page.keyboard.press("Escape");
    const found = asks.getByRole("button", { name: /^Find out why/ });
    await found.press("Enter");
    const asked = page.getByRole("dialog", { name: "Crewmate crew-ab22" });
    await expect(asked.getByRole("region", { name: "Newest report" })).toContainText("The cache key has no Go version.");
    await expect(asked).toContainText("Answer, how sure: high");
    await expect(asked).toContainText("Look at why CI fails, please.");
    await expect(asked).toContainText("Cost $0.41 of $5.00");
    await expect(asked.getByText("I look into crew-ab22.")).toBeVisible();
    expect(await wide(page).then((all) => all.filter((x) => !/overflow-auto/.test(x)))).toEqual([]);
    if (process.env.BFC_SHOTS) await page.screenshot({ path: join(process.env.BFC_SHOTS, "question.png") });
    await asked.getByRole("button", { name: "Close crewmate" }).press("Enter");
    await expect(asked).toBeHidden();
    await expect(asks.getByRole("listitem")).toHaveCount(1);
    expect(readFileSync(join(questions, "crew-ab22.reports.jsonl"), "utf8")).toContain(answer.id);
    await page.keyboard.press("Escape");

    await limit.getByRole("button", { name: "Resume" }).focus();
    await page.keyboard.press("Enter");
    await expect(limit).toBeHidden();
    await expect(card).toHaveCount(0);
    expect(existsSync(mark)).toBe(false);
    await expect(panel.getByRole("button", { name: /^[12] crewmates? at work/ })).toBeVisible();
    await quit();
  } finally {
    await app?.close().catch(() => {});
    app = undefined;
    try {
      if (process.platform === "win32") execFileSync("taskkill", ["/F", "/IM", `${name}.exe`], { stdio: "ignore" });
      else execFileSync("pkill", ["-f", name]);
    } catch {
      // none is left
    }
  }
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// AC-5: Quit ends the turn of the First mate and drops the message that waits.
test("Quit ends the turn, and the message that waits is not sent", async () => {
  test.setTimeout(180_000);
  const [home, parent] = [tempDir(), tempDir()];
  const { ana } = await newProject(parent);
  const { ana: other } = await newProject(tempDir()); // so that the list says where something works
  // A Claude Code of its own name, so that the test can end what is left of it.
  const name = `fakeclaude-${process.pid}`;
  const claude = await buildFakeClaude(parent, name);
  const config = join(ana, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace("  command: claude\n", `  command: '${claude.replaceAll("\\", "/")}'\n`));
  mkdirSync(appDir(home), { recursive: true });
  writeFileSync(join(appDir(home), "settings.json"), JSON.stringify({ repository: ana, repositories: [ana, other] }));
  const turn = join(parent, "turn.pid");
  try {
    const started = await start(home, { FAKECLAUDE_HANG: "1", FAKECLAUDE_PID: turn });
    app = started.app;
    const { page } = started;
    const box = page.getByRole("textbox", { name: "Message to the First mate" });
    await box.fill("Start it");
    await box.press("Enter");
    await expect(page.getByText("First mate is working…")).toBeVisible();
    const head = page.getByRole("button", { name: `First mate of ${ana.split(/[\\/]/).slice(-2).join("/")}` });
    await expect(head.getByText("works", { exact: true })).toBeAttached(); // the other one may work too
    expect(await wide(page)).toEqual([]);
    await expect.poll(() => existsSync(turn), { timeout: 60_000 }).toBe(true);
    await box.fill("This one waits");
    await box.press("Enter");
    await expect(page.getByText("This one waits")).toBeVisible();
    const turnPid = Number(readFileSync(turn, "utf8"));
    expect(alive(turnPid)).toBe(true);

    await quit();
    expect(alive(turnPid)).toBe(false);
    const log = readFileSync(join(ana, ".git", "beforecode", "firstmate", "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as object);
    expect(log).toMatchObject([{ message: "Start it", error: "context canceled" }]);
    expect(log).toHaveLength(1);
  } finally {
    try {
      if (process.platform === "win32") execFileSync("taskkill", ["/F", "/IM", `${name}.exe`], { stdio: "ignore" });
      else execFileSync("pkill", ["-f", name]);
    } catch {
      // none is left
    }
  }
});

// Issue #46, #48: from a new repository to the conversation, without bfc.
test("starts in a repository without plans", async () => {
  const [home, dir] = [tempDir(), tempDir()];
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "config", "user.name", "Ana");
  await git(dir, "config", "user.email", "ana@example.com");
  mkdirSync(appDir(home), { recursive: true });
  writeFileSync(join(appDir(home), "settings.json"), JSON.stringify({ repository: dir }));
  const started = await start(home);
  app = started.app;
  const { page } = started;
  await expect(page.getByRole("heading", { name: /^Start BeforeCode in/ })).toBeVisible();
  expect(await wide(page)).toEqual([]);
  expect(existsSync(join(dir, ".beforecode"))).toBe(false);
  await page.getByRole("button", { name: "I work alone" }).click();
  await expect(page.getByRole("heading", { name: "No plans yet" })).toBeVisible();
  expect(readFileSync(join(dir, ".beforecode", "config.yaml"), "utf8")).toContain("required_approvals: 0");
  await page.getByRole("button", { name: /^bfc-e2e/ }).click();
  await expect(page.getByRole("group", { name: "Repository" }).getByRole("status")).toHaveText(/plans stay in this clone/i);
});

// Issue #22: the window closes, the app stays.
test("stays when its window is closed, and shows it when it is started again", async () => {
  test.setTimeout(120_000);
  const [home, parent] = [tempDir(), tempDir()];
  const { ana } = await newProject(parent);
  mkdirSync(appDir(home), { recursive: true });
  writeFileSync(join(appDir(home), "settings.json"), JSON.stringify({ repository: ana }));
  const started = await start(home);
  app = started.app;
  const { page } = started;
  const box = page.getByRole("textbox", { name: "Message to the First mate" });
  await box.fill("Half a sentence");
  const visible = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((one) => one.isVisible()));
  await expect.poll(visible).toEqual([true]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await expect.poll(visible).toEqual([false]);

  // A second start ends at once, and the first one shows its window.
  expect(await startAgain(app, home)).toBe(0);
  await expect.poll(visible).toEqual([true]);
  await expect(box).toHaveValue("Half a sentence");

  await page.getByRole("button", { name: "Ana", exact: true }).click();
  await quit(() => page.getByRole("button", { name: "Quit BeforeCode" }).click());
});

// Issue #76: what jsdom cannot show of two repositories: the place in the
// conversation, and the page that the app opens at its next start.
test("has two repositories side by side, each as it was left", async () => {
  test.setTimeout(120_000);
  const [home, one, two] = [tempDir(), tempDir(), tempDir()];
  const { ana } = await newProject(one);
  const { ana: other } = await newProject(two);
  const log = Array.from({ length: 30 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), message: `Message ${i}`, reply: "Reply.\n".repeat(5), events: [], error: "", cost: 0 }));
  mkdirSync(join(ana, ".git", "beforecode", "firstmate"), { recursive: true });
  writeFileSync(join(ana, ".git", "beforecode", "firstmate", "log.jsonl"), log.map((turn) => `${JSON.stringify(turn)}\n`).join(""));
  mkdirSync(appDir(home), { recursive: true });
  // As the app before the list left it.
  writeFileSync(join(appDir(home), "settings.json"), JSON.stringify({ repository: ana, repositories: [ana, other] }));

  let started = await start(home);
  app = started.app;
  let { page } = started;
  const names = [ana, other].map((dir) => dir.split(/[\\/]/).slice(-2).join("/"));
  const list = () => page.getByRole("navigation", { name: "Plans" });
  const head = (i: number) => list().getByRole("button", { name: `First mate of ${names[i]}` });
  const box = () => page.getByRole("textbox", { name: "Message to the First mate" });
  await expect(list().getByRole("button", { name: "Payments" })).toHaveCount(2);
  const middle = page.getByText("Message 12", { exact: true });
  await middle.scrollIntoViewIfNeeded();
  await expect(middle).toBeInViewport();
  const top = () => page.getByRole("log").evaluate((el) => el.parentElement!.parentElement!.scrollTop);
  const before = await top();
  expect(before).toBeGreaterThan(0);
  await box().fill("Half a sentence");

  await head(1).click();
  await expect(box()).toHaveValue("");
  await expect(middle).toBeHidden();
  await head(0).click();
  await expect(box()).toHaveValue("Half a sentence");
  expect(await top()).toBe(before);
  expect(await wide(page)).toEqual([]);

  await head(1).press("Enter");
  await list().getByRole("button", { name: `Plans of ${names[0]}` }).press("Enter");
  await expect(list().getByRole("button", { name: "Payments" })).toHaveCount(1);
  await quit();
  started = await start(home);
  ({ app, page } = started);
  await expect(head(1)).toHaveAttribute("aria-current", "page");
  await expect(list().getByRole("button", { name: `Plans of ${names[0]}` })).toHaveAttribute("aria-expanded", "false");

  // Removed from the list, it is still on the disk.
  await page.getByRole("button", { name: names[1], exact: true }).click();
  await page.getByRole("button", { name: "Remove from the list" }).click();
  await expect(page.getByRole("button", { name: "Ana", exact: true })).toBeVisible();
  expect(JSON.parse(readFileSync(join(appDir(home), "settings.json"), "utf8"))).toEqual({ repository: ana, repositories: [ana] });
  expect(existsSync(join(other, ".git"))).toBe(true);
});

// #67: the server runs only with the settings of it, and Quit ends the stream of a device.
test("answers a paired device, and quits without waiting for it", async () => {
  test.setTimeout(120_000);
  const home = tempDir();
  const { ana } = await newProject(tempDir());
  const free = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => free.once("listening", resolve));
  const { port } = free.address() as AddressInfo;
  await new Promise((resolve) => free.close(resolve));
  const [host, login, secret] = ["computer.example.ts.net:8444", "ann@example.com", "a-secret"];
  mkdirSync(appDir(home), { recursive: true });
  writeFileSync(join(appDir(home), "settings.json"), JSON.stringify({ repository: ana, repositories: [ana], devices: { port, origin: `https://${host}` } }));
  writeFileSync(join(appDir(home), "devices.json"), JSON.stringify([{ id: "1", name: "Phone", login, hash: createHash("sha256").update(secret).digest("hex"), pairedAt: 1, seenAt: 1 }]));
  const events = (headers: Record<string, string>) =>
    new Promise<IncomingMessage>((resolve, reject) => get({ host: "127.0.0.1", port, path: "/events", headers: { host, cookie: `__Host-beforecode=${secret}`, ...headers } }, resolve).on("error", reject));

  app = (await start(home)).app;
  await expect.poll(() => events({}).then((r) => (r.resume(), r.statusCode), () => 0), { timeout: 30_000 }).toBe(403);
  const stream = await events({ "tailscale-user-login": login });
  expect(stream.statusCode).toBe(200);
  let text = "";
  const ended = new Promise((resolve) => stream.on("data", (data: Buffer) => (text += data.toString())).on("error", () => {}).once("close", resolve));
  await expect.poll(() => text, { timeout: 40_000 }).toContain("event: sync");
  await quit();
  await ended;
});

test("ends with its window when no repository was opened", async () => {
  app = (await start(tempDir())).app;
  await quit(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()));
});

// Plan bfc-efwv AC-6, through Electron's own network: without a click nothing
// is downloaded; a download with a wrong checksum is not installed, and the app
// says so and stays usable. No installer runs here.
test("offers an update and refuses a download with a wrong checksum", async () => {
  const asked: string[] = [];
  const installer = Buffer.from("not an installer");
  const sum = Buffer.alloc(64).toString("base64");
  const file = process.platform === "win32" ? "BeforeCode-9.0.0.exe" : "BeforeCode.AppImage";
  const server = createServer((req, res) => {
    const path = new URL(req.url!, "http://localhost").pathname;
    asked.push(path);
    if (path.endsWith(".yml")) return void res.end(`version: 9.0.0\nfiles:\n  - url: ${file}\n    sha512: ${sum}\n    size: ${installer.length}\npath: ${file}\nsha512: ${sum}\n`);
    if (path === `/${file}`) return void res.end(installer);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const dir = tempDir();
    const config = join(dir, "update.yml");
    writeFileSync(config, `provider: generic\nurl: http://127.0.0.1:${(server.address() as AddressInfo).port}\nupdaterCacheDirName: bfc-e2e\n`);
    // Where electron-updater keeps a download, and the AppImage it would replace.
    const appImage = join(dir, "current.AppImage");
    writeFileSync(appImage, "the installed app");
    const started = await start(tempDir(), { BFC_TEST_UPDATE_CONFIG: config, LOCALAPPDATA: dir, XDG_CACHE_HOME: dir, APPIMAGE: appImage });
    app = started.app;
    const { page } = started;

    const button = page.getByRole("button", { name: "Update to 9.0.0 and restart" });
    await expect(button).toBeVisible();
    expect(asked).not.toContain(`/${file}`);
    await button.click();
    await expect(page.getByRole("alert")).toContainText("checksum mismatch");
    expect(asked).toContain(`/${file}`);
    await expect(page.getByRole("link", { name: "Release page" })).toBeVisible();
    await expect(button).toBeEnabled();
    await expect(page.getByRole("button", { name: "Open repository…" })).toBeEnabled();
    expect(await page.evaluate(() => Object.keys((window as unknown as { updates: object }).updates).sort())).toEqual(["InstallUpdate", "RestartToUpdate", "Update", "on"]);
    expect(readFileSync(appImage, "utf8")).toBe("the installed app");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
