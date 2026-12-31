/** The documents of a plan, as its page names them. */
export type Doc = "plan" | "intent";

export const docNames: Record<Doc, string> = { plan: "Plan document", intent: "Intent" };

/** Edit is a document while its author types: before is what the edit began with, and what the app compares when it saves. */
export interface Edit {
  text: string;
  before: string;
}

/** A text field has only line feeds. */
const typed = (text: string) => text.replace(/\r\n?/g, "\n");

export const beginEdit = (before: string): Edit => ({ text: typed(before), before });

/** isChanged says whether there is something to save. */
export const isChanged = ({ text, before }: Edit) => text !== typed(before);
