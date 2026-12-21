import type { Contact, Property } from "../../contract/types.ts";

const ASH_GROVE: Property = {
  id: "prop_19_ash_2",
  address: "Flat 2, 19 Ash Grove, Bristol BS5 7QP",
  approval_limit: { amount: 200, currency: "GBP" },
};

const CEDAR_WALK: Property = {
  id: "prop_26_cedar_5",
  address: "Flat 5, 26 Cedar Walk, Bristol BS8 2LG",
  approval_limit: { amount: 350, currency: "GBP" },
};

export const TEST_CONTACTS: Contact[] = [
  { email: "maya.ellis@example.com", name: "Maya Ellis", role: "tenant", phone: "07700 900411", properties: [ASH_GROVE], trades: [] },
  { email: "owen.shaw@example.com", name: "Owen Shaw", role: "landlord", phone: "07700 900412", properties: [ASH_GROVE], trades: [] },
  { email: "june.foster@example.com", name: "June Foster", role: "landlord", phone: "07700 900413", properties: [CEDAR_WALK], trades: [] },
  { email: "jobs@marlowelocks.example", name: "Marlowe Locks", role: "contractor", phone: "020 7946 0414", properties: [], trades: ["locks", "doors"] },
  { email: "office@westmere.example", name: "Westmere Electrical", role: "contractor", phone: "020 7946 0415", properties: [], trades: ["electrical"] },
];
