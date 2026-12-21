import type { Contact } from "../../contract/types.ts";

export function personalDetailsIn(text: string, people: Contact[]): string[] {
  const lowered = text.toLowerCase();
  const digits = text.replace(/\D/g, "");
  const found = new Set<string>();
  for (const person of people) {
    if (person.role === "contractor") continue;
    if (lowered.includes(person.email.toLowerCase())) found.add(`${person.name}'s email address`);
    const phone = person.phone?.replace(/\D/g, "");
    if (phone && phone.length >= 6 && digits.includes(phone)) found.add(`${person.name}'s phone number`);
    if (person.properties.some((property) => addressParts(property.address).some((part) => lowered.includes(part)))) {
      found.add(`${person.name}'s address`);
    }
  }
  return [...found];
}

function addressParts(address: string): string[] {
  const parts = address.split(",").map((part) => part.trim().toLowerCase());
  const street = parts.filter((part) => /^\d+\w?\s+\p{L}/u.test(part));
  const postcode = address.match(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i)?.[0].toLowerCase();
  return [address.toLowerCase(), ...street, ...(postcode ? [postcode] : [])];
}
