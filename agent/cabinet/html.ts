export const STYLE = `
    body { font: 15px/1.4 system-ui, sans-serif; margin: 2rem; color: #1d1d1f; }
    a { color: #0b57d0; text-decoration: none; }
    header { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; }
    .clock { font: 13px ui-monospace, Menlo, monospace; color: #666; }
    h1 { font-size: 22px; margin: .4rem 0 .2rem; }
    h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: #666; margin: 1.8rem 0 .4rem; }
    table { border-collapse: collapse; width: 100%; }
    th { text-align: left; font-weight: 600; border-bottom: 2px solid #ddd; padding: .45rem .5rem; }
    td { padding: .5rem; border-bottom: 1px solid #eee; vertical-align: top; }
    td.none { color: #888; text-align: center; padding: 1rem; }
    .mail { color: #777; font-size: 12.5px; margin-top: .2rem; }
    .tag { font-size: 12px; font-weight: 600; padding: 1px 8px; border-radius: 20px; white-space: nowrap; }
    .emergency { color: #c62828; background: #fdecea; }
    .urgent { color: #b26a00; background: #fff4e0; }
    .routine { color: #2e6b3a; background: #e8f5ea; }
    .new { background: #fdecea; color: #c62828; font-size: 12px; font-weight: 600; padding: 1px 7px; border-radius: 4px; }
    .sub { color: #555; }
    .grid { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 2rem; align-items: start; }
    .stopped { background: #fff8e1; border: 1px solid #f2d27a; border-radius: 10px; padding: .9rem 1.1rem; }
    .notice { background: #e8f0fe; border: 1px solid #aecbfa; border-radius: 10px; padding: .6rem 1rem; margin: 1rem 0; }
    .refused { background: #fdecea; border: 1px solid #f5b7b1; border-radius: 10px; padding: .6rem 1rem; margin: .6rem 0; }
    .panel { border: 1px solid #ddd; border-radius: 10px; padding: 1rem 1.1rem; background: #fafafa; position: sticky; top: 1rem; }
    .panel h3 { font-size: 15px; margin: 0 0 .4rem; }
    .panel form + form, .panel form + h3, .panel h3 + form { margin-top: .4rem; }
    .label { font-size: 13px; font-weight: 600; margin: .8rem 0 .3rem; display: block; }
    textarea { width: 100%; box-sizing: border-box; min-height: 90px; font: 14px/1.4 system-ui, sans-serif; padding: .5rem; border: 1px solid #bbb; border-radius: 6px; }
    select { font-size: 14px; padding: .2rem .4rem; }
    .opt { display: flex; gap: .5rem; padding: .35rem .4rem; border-radius: 6px; }
    .opt small, .off small { display: block; color: #666; font-size: 12.5px; }
    .off { color: #999; font-size: 13px; margin: .3rem 0 0 .4rem; }
    button { padding: .45rem .9rem; border-radius: 7px; font-weight: 600; font-size: 14px; border: 1px solid #0b57d0; background: #0b57d0; color: #fff; cursor: pointer; margin-top: .8rem; }
    button.ghost { background: #fff; color: #0b57d0; }
    hr { border: 0; border-top: 1px solid #ddd; margin: 1.2rem 0; }
    .hint { font-size: 12.5px; color: #666; margin-top: .5rem; }
    dl { display: grid; grid-template-columns: 150px 1fr; gap: .25rem .8rem; margin: 0; font-size: 14px; }
    dt { color: #666; }
    dd { margin: 0; white-space: pre-wrap; }
    .letter { border-left: 3px solid #8ab4f8; padding: .5rem .9rem; margin: .7rem 0; background: #fff; }
    .letter.out { border-color: #81c995; background: #f6fbf7; }
    .letter.pending { border-color: #fbbc04; background: #fffbea; }
    .meta { font-size: 12.5px; color: #666; margin-bottom: .25rem; }
    .meta b { color: #1d1d1f; }
    .body { white-space: pre-wrap; font-size: 14px; }
    .over { color: #c62828; font-weight: 600; }
    .soon { color: #b26a00; font-weight: 600; }
    .entry { font: 12.5px ui-monospace, Menlo, monospace; color: #6a4fb3; margin: .3rem 0 .3rem .9rem; }
`;

export function document(title: string, body: string, refreshSeconds?: number): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  ${refreshSeconds ? `<meta http-equiv="refresh" content="${refreshSeconds}">` : ""}
  <title>${escape(title)}</title>
  <style>${STYLE}</style>
</head>
<body>
${body}
</body>
</html>`;
}

export const ESTIMATE_SHOWN_FROM_MS = 60_000;

export function clock(serverTime: Date | null, estimated: Date | null = null): string {
  const ahead = serverTime && estimated && estimated.getTime() - serverTime.getTime() >= ESTIMATE_SHOWN_FROM_MS;
  const estimate = ahead ? ` · <span class="soon">≈ ${time(estimated.toISOString())} estimated</span>` : "";
  return `<span class="clock">server time ${serverTime ? time(serverTime.toISOString()) : "unknown"} (last seen)${estimate}</span>`;
}

export function dueTime(at: Date, serverTime: Date | null): string {
  const sameDay = !serverTime || at.toISOString().slice(0, 10) === serverTime.toISOString().slice(0, 10);
  const day = sameDay ? "" : `${at.getUTCDate()} ${at.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })} `;
  return `${day}${time(at.toISOString())}`;
}

export function dueClass(at: Date, serverTime: Date | null, estimated: Date | null): string {
  if (serverTime && at <= serverTime) return "over";
  if (estimated && at <= estimated) return "soon";
  return "";
}

export function time(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? escape(iso) : date.toISOString().slice(11, 16);
}

export function minutesBetween(fromIso: string | null, to: Date | null): number | null {
  if (!fromIso || !to) return null;
  const from = Date.parse(fromIso);
  if (Number.isNaN(from)) return null;
  return Math.max(0, Math.round((to.getTime() - from) / 60_000));
}

export function ago(minutes: number | null): string {
  if (minutes === null) return "";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min ago`;
}

export function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
