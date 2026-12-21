const QUOTE_INTRO = /^On .+wrote:\s*$/;
const ORIGINAL_MESSAGE = /^-+\s*Original Message\s*-+$/i;

export function withoutQuotedOriginal(text: string): string {
  const lines = text.split("\n");
  const end = lines.findIndex((line) => {
    const trimmed = line.trim();
    return trimmed.startsWith(">") || QUOTE_INTRO.test(trimmed) || ORIGINAL_MESSAGE.test(trimmed);
  });
  const fresh = (end === -1 ? lines : lines.slice(0, end)).join("\n").trim();
  return fresh === "" ? text.trim() : fresh;
}
