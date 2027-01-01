import { beforeAll, expect, it } from "vitest";
import { calls, remove, tempDir, waitFor, write } from "../../test/fake";
import { plainEnvironment } from "../../test/repository";
import { newService, type Sent } from "../../test/service";
import { draft, id, person, short, solo } from "../../test/solo";
import { PlanReader } from "./plans/reader";

beforeAll(() => plainEnvironment(tempDir()));

const reply = '{"id":"01R","author":{"name":"Ada","email":"ada@example.com"},"at":"2026-12-09T10:01:00Z","agent":"claude-code","reply_to":"01Q","options":[],"recommended":null,"body":"Because."}';
const running = "another Question on this plan is being answered by Claude; wait for it or stop it";
/** A Message of the AI that can be asked again. */
const said = id(1, 9);

/** turnRepo has two plans and a Claude that answers as answer.json says. */
async function turnRepo(): Promise<string> {
  const repo = await solo([{ ...draft(1, { 9: `---\n${person("Ana")}agent: claude-code\n---\n\nIt retries.\n` }), ...draft(2) }]);
  write(repo, { "answer.json": reply });
  return repo;
}

const kinds = (sent: Sent) => sent.turn.map((e) => e.kind).join(" ");
const wait = (sent: Sent, kind: string) => waitFor(() => sent.turn.find((e) => e.kind === kind)!);
const messages = async (repo: string) => (await new PlanReader().plan(repo, short(1))).messages;

it("asks Claude: the lines stream, then the reply comes, then a sync", async () => {
  const repo = await turnRepo();
  write(repo, { "answer.stream": "Reading the plan.\nWriting the reply.\n" });
  const { service, sent } = newService();
  const question = await service.AskClaude(repo, short(1), "plan.md#approach", "Why?");
  expect(question).toMatchObject({ to: ["ai"], ref: "plan.md#approach", body: "Why?" });
  expect(await wait(sent, "answered")).toMatchObject({ plan: short(1), question: question.id, reply: { id: "01R", agent: "claude-code" } });
  await sent.syncs(1);
  expect(kinds(sent)).toBe("started text text answered");
  expect(sent.turn[1].text).toBe("Reading the plan.");
  expect(calls(repo)).toEqual([`answer|${question.id}|--json`]);
  expect((await messages(repo)).at(-1)).toMatchObject({ id: question.id, answered: false });
  expect(await service.Answering(repo, short(1))).toBe("");
});

it("runs one turn per plan and stops it", async () => {
  const repo = await turnRepo();
  write(repo, { "answer.hang": "" });
  const { service, sent } = newService();
  await service.Answer(repo, short(1), "01Q");
  expect(await service.Answering(repo, short(1))).toBe("01Q");
  await expect(service.Answer(repo, short(1), "01X")).rejects.toThrow(running);
  await expect(service.AskClaude(repo, short(1), "", "Another?")).rejects.toThrow(running);
  await expect(service.AskClaudeAgain(repo, short(1), said, "Another?")).rejects.toThrow(running);
  await service.Answer(repo, short(2), "01Y"); // a turn on another plan
  await service.StopAnswer(repo, short(1));
  expect(sent.turn.filter((e) => e.plan === short(1)).map((e) => e.kind)).toEqual(["started", "stopped"]);
  await service.StopAnswer(repo, short(1)); // none runs
  // AC-5: closing stops the others.
  await service.StopAll();
  expect(await service.Answering(repo, short(2))).toBe("");
  expect(sent.turn.at(-1)).toMatchObject({ plan: short(2), kind: "stopped" });
  expect(sent.sync).toEqual([]);
  expect(await messages(repo)).toHaveLength(1);
});

// AC-5: a Question whose write ends while the app closes gets no turn.
it("starts no turn while it closes", async () => {
  const repo = await turnRepo();
  const { service, sent } = newService();
  const asked = expect(service.AskClaude(repo, short(1), "", "Why?")).rejects.toThrow("the app is closing");
  await service.StopAll();
  await asked;
  expect(sent.turn).toEqual([]);
});

it("reports a failed turn with its error, and answers the same Question again", async () => {
  const repo = await turnRepo();
  write(repo, { "answer.err": "Error: the Claude Code turn failed: rate limited\n" });
  const { service, sent } = newService();
  await service.Answer(repo, short(1), "01Q");
  expect(await wait(sent, "failed")).toMatchObject({ error: "the Claude Code turn failed: rate limited", missingClaude: false, installURL: "" });
  expect(kinds(sent)).toBe("started failed");

  remove(repo, "answer.err");
  await service.Answer(repo, short(1), "01Q");
  await wait(sent, "answered");
  await sent.syncs(1);
  expect(calls(repo)).toEqual(["answer|01Q|--json", "answer|01Q|--json"]);
});

it("names a missing claude", async () => {
  const repo = await turnRepo();
  write(repo, { "answer.err": 'Error: cannot start Claude Code: "claude" is not installed or not on PATH\n' });
  const { service, sent } = newService();
  await service.Answer(repo, short(1), "01Q");
  expect(await wait(sent, "failed")).toMatchObject({ missingClaude: true, installURL: "https://docs.anthropic.com/en/docs/claude-code/overview" });
});

it("asks Claude again under its Message", async () => {
  const repo = await turnRepo();
  const { service, sent } = newService();
  const question = await service.AskClaudeAgain(repo, short(1), said, "And refunds?");
  await wait(sent, "answered");
  await sent.syncs(1);
  expect(question).toMatchObject({ reply_to: said, to: ["ai"], body: "And refunds?" });
  expect(calls(repo)).toEqual([`answer|${question.id}|--json`]);
});
