const FALLBACK_NAME = "Harbour Lane Lettings";

export const AGENCY_NAME = agencyNameFromPage() ?? FALLBACK_NAME;

function agencyNameFromPage(): string | null {
  if (typeof document === "undefined") return null;
  return document.querySelector<HTMLMetaElement>('meta[name="agency"]')?.content.trim() || null;
}
