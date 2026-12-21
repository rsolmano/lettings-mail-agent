import { describe, expect, test } from "bun:test";
import { withoutQuotedOriginal } from "./quoted.ts";

describe("withoutQuotedOriginal", () => {
  test("drops the original a mail client quotes under an \"On … wrote:\" line", () => {
    const reply = "All right, approved.\n\nPeter\n\nOn Mon, 13 Apr 2026 09:46, Harbour Lane Lettings wrote:\n> Do you approve?";
    expect(withoutQuotedOriginal(reply)).toBe("All right, approved.\n\nPeter");
  });

  test("drops lines quoted with >", () => {
    expect(withoutQuotedOriginal("Booked: today 14–16.\n> Please go ahead")).toBe("Booked: today 14–16.");
  });

  test("drops a forwarded original", () => {
    expect(withoutQuotedOriginal("See below.\n-----Original Message-----\nFrom: someone")).toBe("See below.");
  });

  test("keeps an email that quotes nothing as it is", () => {
    expect(withoutQuotedOriginal("  The key turns but the door doesn't lock.  ")).toBe("The key turns but the door doesn't lock.");
  });

  test("keeps the whole text when nothing but the quote is left", () => {
    expect(withoutQuotedOriginal("> only a quote")).toBe("> only a quote");
  });
});
