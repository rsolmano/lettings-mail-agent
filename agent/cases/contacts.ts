import type { Contact, Property, Role } from "../../contract/types.ts";
import type { Api } from "../api.ts";

export class ContactBook {
  private readonly byRole = new Map<Role, Promise<Contact[]>>();

  constructor(private readonly api: Api) {}

  async whoIs(email: string): Promise<Contact | null> {
    const [contact] = await this.api.findContacts({ email });
    return contact ?? null;
  }

  async trades(): Promise<string[]> {
    const contractors = await this.everyone("contractor");
    return [...new Set(contractors.flatMap((contractor) => contractor.trades))];
  }

  async contractorsFor(trade: string | null): Promise<Contact[]> {
    if (!trade) return [];
    return (await this.everyone("contractor")).filter((contractor) => contractor.trades.includes(trade));
  }

  async landlordOf(propertyId: string | null): Promise<{ landlord: Contact; property: Property } | null> {
    if (!propertyId) return null;
    for (const landlord of await this.everyone("landlord")) {
      const property = landlord.properties.find((owned) => owned.id === propertyId);
      if (property) return { landlord, property };
    }
    return null;
  }

  async peopleWithPersonalData(): Promise<Contact[]> {
    const [tenants, landlords] = await Promise.all([this.everyone("tenant"), this.everyone("landlord")]);
    return [...tenants, ...landlords];
  }

  private everyone(role: Role): Promise<Contact[]> {
    let listed = this.byRole.get(role);
    if (!listed) {
      listed = this.api.findContacts({ role }).catch((error) => {
        this.byRole.delete(role);
        throw error;
      });
      this.byRole.set(role, listed);
    }
    return listed;
  }
}
