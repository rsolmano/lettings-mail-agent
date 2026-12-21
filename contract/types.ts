export interface Address {
  email: string;
  name?: string;
}

export interface MessageHeaders {
  message_id: string;
  in_reply_to: string | null;
  references: string[];
}

export type Direction = "inbound" | "outbound";

export interface Message {
  id: string;
  thread_id: string;
  direction: Direction;
  from: Address;
  to: Address[];
  cc: Address[];
  subject: string;
  text: string;
  date: string;
  in_reply_to: string | null;
  headers: MessageHeaders;
}

export interface MessageList {
  messages: Message[];
  next_cursor: string | null;
  cursor: string;
}

export interface SendMessage {
  to: string[];
  cc?: string[];
  subject?: string;
  text: string;
  in_reply_to?: string;
}

export interface Subscribe {
  url: string;
}

export interface ChatCompletionRequest {
  model: string;
  messages: Record<string, unknown>[];
  stream?: boolean;
  [key: string]: unknown;
}

export interface DecisionRequest {
  model: string;
  state: unknown;
  questions: Record<string, Record<string, unknown>>;
}

export type WebhookEventType = "message.received" | "ping";

export interface WebhookPayload {
  id: string;
  type: WebhookEventType;
  created_at: string;
  data: { message_id?: string; thread_id?: string };
}

export interface Subscription {
  id: string;
  url: string;
  secret: string;
  created_at: string;
}

export interface Subscribed {
  subscription: Subscription;
  ping: { delivered: boolean; http_status: number | null; error: string | null };
}

export interface CurrentSubscription {
  subscription: Subscription | null;
}

export type Role = "tenant" | "landlord" | "contractor";

export interface Property {
  id: string;
  address: string;
  approval_limit: { amount: number; currency: string };
}

export interface Contact {
  email: string;
  name: string;
  role: Role;
  phone: string | null;
  properties: Property[];
  trades: string[];
}

export interface ContactList {
  contacts: Contact[];
}

export interface ApiError {
  error: { code: string; message: string; type?: string };
}

export const WEBHOOK_HEADERS = {
  timestamp: "x-sim-timestamp",
  signature: "x-sim-signature",
  eventId: "x-sim-event-id",
  attempt: "x-sim-delivery-attempt",
} as const;
