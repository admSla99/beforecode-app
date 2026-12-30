import { cn } from "@/lib/utils";

/** ErrorMessage shows the text of an error; the app keeps running. */
export function ErrorMessage({ message, className }: { message: string; className?: string }) {
  return (
    <div role="alert" className={cn("rounded-lg bg-warning-background px-3 py-2 whitespace-pre-wrap text-warning", className)}>
      {message}
    </div>
  );
}
