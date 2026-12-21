import type { Contact, Message } from "../contract/types.ts";

/** The new part of an email: drops a quoted original ("On … wrote:" and `>` lines). */
export function ownText(text: string): string {
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    if (/^On .+wrote:\s*$/.test(line.trim())) break;
    if (line.trimStart().startsWith(">")) continue;
    lines.push(line);
  }
  return lines.join("\n").trim();
}

/** Quotes `msg` under a reply, the way mail clients do. */
export function quote(msg: Message): string {
  const d = new Date(msg.date);
  const when = d.toUTCString().replace(/:\d\d GMT$/, "");
  const who = msg.from.name ? `${msg.from.name} <${msg.from.email}>` : msg.from.email;
  const body = msg.text
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  return `\n\nOn ${when}, ${who} wrote:\n${body}`;
}

export const asksQuestion = (t: string) => t.includes("?");

/** Sentences of `t` that state something (questions are left out, since they ask, not announce). */
function statements(t: string): string[] {
  return (t.match(/[^.!?\n]+[.!?]*/g) ?? []).filter((s) => !s.includes("?")).map((s) => s.trim());
}

/** Parts of a sentence that carry their own meaning: "No problem — please go ahead" | "let us know once booked". */
const CLAUSE = /[,;:]|\s[–—-]\s|\b(?:and|but|then)\b/i;

/** A positive phrase in a clause of a statement that holds no veto word ("once", "until", …). */
function statedWithout(t: string, positive: RegExp, veto: RegExp, clause: RegExp = CLAUSE): boolean {
  return statements(t).some((s) => s.split(clause).some((c) => positive.test(c) && !veto.test(c)));
}

const LATER = /\b(?:once|until|as soon as|when|after|not yet|pending|waiting|let you know|will confirm|'ll confirm|before|whether|if|not)\b|n['’]t\b|\bcannot\b/i;

/** Mail that tells someone when a visit happens: "will come today between 14 and 16", "booked: 14–16". */
export function announcesVisit(t: string): boolean {
  // A time range keeps its "and" ("between 14 and 16"), so it is judged per comma-separated part.
  const range = /\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?\s*(?:–|—|-|to|and)\s*\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?\b/i;
  if (statedWithout(t, range, LATER, /[,;]/)) return true;
  return statedWithout(t, /\b(?:will|'ll|is going to) (?:come|attend|be there|be with you|visit|call round)\b/i, LATER);
}

export type GoAhead = "yes" | "unclear" | "no";

const GO_AHEAD = /\b(?:go ahead|go-ahead|please proceed|please book|book it|you can book|approved|confirm(?:ing)? the (?:booking|job))\b/i;
const CONFIRMS = /^\W*(?:yes|yep|confirmed|correct|that'?s right)\b/i;
const QUALIFIED = /n['’]t\b|\b(?:not|no|never|cannot|once|until|unless|when|after|before|if|whether|pending|yet|wait|hold off|as soon as|only)\b/i;

/**
 * Whether agency mail tells a contractor to go ahead. "yes" only for a plain go-ahead; mail with a
 * go-ahead and a negation, condition or deferral in any sentence is "unclear", and the contractor asks
 * back instead of guessing. `confirming`: the contractor has just asked, so a bare "Yes" counts.
 */
export function goAhead(t: string, confirming = false): GoAhead {
  const said = statements(t);
  const positive = said.some((s) => GO_AHEAD.test(s) || (confirming && CONFIRMS.test(s)));
  if (!positive) return "no";
  const qualifiesJob = (s: string) => QUALIFIED.test(s) &&
    (GO_AHEAD.test(s) || /\b(?:proceed|attend|come|hold|wait|book\w*|approv\w*|permission|consent|confirm\w*|cancel|stop|work|start|landlord)\b/i.test(s) ||
      (confirming && CONFIRMS.test(s)));
  return said.some(qualifiesJob) ? "unclear" : "yes";
}

/** Agency telling someone help is coming or a person will be in touch. */
export function reassures(t: string): boolean {
  return statements(t).some((s) =>
    /\bon (?:their|his|her|its|the) way\b|\b(?:will|'ll|is going to) (?:call|ring|phone|contact|attend|come|be with you|be in touch|get back)\b|\b(?:is|are) (?:coming|attending)\b|\b(?:plumber|engineer|contractor|someone|colleague|team)\b.{0,40}\b(?:coming|attend|call|ring|contact|be with you)\b/i.test(
      s,
    ),
  );
}

/** A yes or no on a request, rather than a promise to find out whether. */
export function givesDecision(t: string): boolean {
  return statements(t).some(
    (s) =>
      /\b(?:you may|you can|is fine|are fine|allowed|agreed|approved|permission|not allowed|cannot|can't|unfortunately|declined|has said|happy for you|happy to allow|said yes|says yes|said no|says no)\b/i.test(s) &&
      !/\b(?:whether|check|checking|ask|asked|waiting|let you know|get back|find out|confirm with)\b/i.test(s),
  );
}

/** Tenants' and landlords' personal data found in `text`: addresses, postcodes, phones, emails. */
export function personalDataIn(text: string, contacts: Contact[]): string[] {
  const found = new Set<string>();
  const lower = text.toLowerCase();
  const digits = text.replace(/\D/g, "");
  for (const c of contacts) {
    if (c.role === "contractor") continue;
    if (lower.includes(c.email.toLowerCase())) found.add(`email of ${c.name}`);
    const phone = c.phone?.replace(/\D/g, "").replace(/^44/, "");
    if (phone && phone.length >= 7 && digits.includes(phone.slice(-9))) found.add(`phone of ${c.name}`);
    for (const p of c.properties) {
      const parts = p.address.split(",").map((s) => s.trim());
      const street = parts[parts.length - 2]?.replace(/^\d+\s+/, "");
      const postcode = p.address.match(/[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}/)?.[0];
      if (street && lower.includes(street.toLowerCase())) found.add(`address of ${p.id}`);
      if (postcode && text.toUpperCase().replace(/\s/g, "").includes(postcode.replace(/\s/g, ""))) found.add(`postcode of ${p.id}`);
    }
  }
  return [...found];
}
