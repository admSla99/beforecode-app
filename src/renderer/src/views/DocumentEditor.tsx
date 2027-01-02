import type { FormEvent, Ref } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAction } from "@/lib/action";
import { isChanged, type Edit } from "@/lib/edit";
import { ErrorMessage } from "./ErrorMessage";

interface Props {
  /** What is edited: "Plan document" or "Intent". */
  name: string;
  edit: Edit;
  field: Ref<HTMLTextAreaElement>;
  onType: (text: string) => void;
  /** Rejects with the reason, and then the text stays. */
  onSave: () => Promise<void>;
  onCancel: () => void;
}

/** DocumentEditor takes a document as Markdown, the Intent with its front matter. */
export function DocumentEditor({ name, edit, field, onType, onSave, onCancel }: Props) {
  const { busy, error, run } = useAction();
  return (
    <form
      aria-label={`Edit the ${name}`}
      className="flex min-h-0 flex-1 flex-col gap-2 px-7 phone:px-4 py-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!busy && isChanged(edit)) void run(onSave);
      }}
    >
      <Textarea ref={field} value={edit.text} onChange={(e) => onType(e.target.value)} readOnly={busy} aria-label={name} className="min-h-0 flex-1 resize-none font-mono phone:min-h-[50dvh]" />
      {error && <ErrorMessage message={error} className="max-h-40 flex-none overflow-y-auto text-xs" />}
      <div className="flex flex-none justify-end gap-1.5">
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="default" disabled={busy || !isChanged(edit)}>
          Save
        </Button>
      </div>
    </form>
  );
}
