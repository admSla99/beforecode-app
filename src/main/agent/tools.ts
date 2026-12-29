// What the tools of every agent in the app share: one server in the process of
// the app, whose tools check their input and answer a failure as an error.
import type { SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk/core";
import { z } from "zod";

/** The name of the server of the tools, and the harness that the Events and Messages name. */
export const server = "beforecode";
export const harness = "claude-code";

/** Tool is a tool as a session takes it. */
export type Tool = SdkMcpToolDefinition<z.ZodRawShape>;

/** The most that one answer of a tool may have: each later turn pays for it again. */
const maxAnswer = 30_000;

/** shown is a value as the agent reads it. */
function shown(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  return text.length > maxAnswer ? `${text.slice(0, maxAnswer)}\n… cut after ${maxAnswer} characters` : text;
}

/** define makes a tool whose input is checked, and whose failure is an answer. */
export function define<Shape extends z.ZodRawShape>(name: string, description: string, shape: Shape, run: (input: z.infer<z.ZodObject<Shape>>) => Promise<unknown>, readOnly = false): Tool {
  const handler = async (input: unknown) => {
    try {
      return { content: [{ type: "text" as const, text: shown(await run(z.object(shape).parse(input))) }] };
    } catch (e) {
      return { content: [{ type: "text" as const, text: shown((e as Error).message) }], isError: true };
    }
  };
  return { name, description, inputSchema: shape, handler, annotations: { readOnlyHint: readOnly } } as unknown as Tool;
}
