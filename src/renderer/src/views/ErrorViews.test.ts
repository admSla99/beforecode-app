import { describe, expect, it } from "vitest";
import { render, screen } from "../../../../test/render";
import { ErrorMessage } from "./ErrorMessage";

describe("ErrorMessage", () => {
  // AC-4: the text of an error is shown as it is.
  it("shows the text", () => {
    render(ErrorMessage, { message: "not a git repository (or any of the parent directories)" });
    expect(screen.getByRole("alert").textContent).toBe("not a git repository (or any of the parent directories)");
  });
});
