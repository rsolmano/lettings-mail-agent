import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { Message } from "../../contract/types.ts";
import type { CaseFacts } from "../cases/facts.ts";
import {
  CASE_CONTROLS,
  CASE_KINDS,
  CASE_MAIL_EVENTS,
  CASE_STAGES,
  CASE_WORK,
  DECISION_ACTIONS,
  EMAIL_PURPOSES,
  OUTBOX_STATUSES,
  URGENCIES,
} from "../rules/vocabulary.ts";

export const MESSAGE_STATUSES = ["new", "processing", "done", "awaiting_operator", "failed"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const DIRECTIONS = ["inbound", "outbound"] as const;

export const syncState = sqliteTable("sync_state", {
  id: integer("id").primaryKey(),
  inboxCursor: text("inbox_cursor"),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  threadId: text("thread_id").notNull(),
  fromEmail: text("from_email").notNull(),
  subject: text("subject").notNull(),
  date: text("date").notNull(),
  raw: text("raw", { mode: "json" }).$type<Message>().notNull(),
  storedAt: text("stored_at").notNull(),
  status: text("status", { enum: MESSAGE_STATUSES }).notNull().default("new"),
  direction: text("direction", { enum: DIRECTIONS }).notNull().default("inbound"),
  attempts: integer("attempts").notNull().default(0),
  operatorCase: text("operator_case"),
});

export const cases = sqliteTable("cases", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  kind: text("kind", { enum: CASE_KINDS }).notNull(),
  trade: text("trade"),
  stage: text("stage", { enum: CASE_STAGES }).notNull().default("new"),
  control: text("control", { enum: CASE_CONTROLS }).notNull().default("agent"),
  work: text("work", { enum: CASE_WORK }).notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  urgency: text("urgency", { enum: URGENCIES }).notNull(),
  urgencyWhy: text("urgency_why"),
  propertyId: text("property_id"),
  propertyAddress: text("property_address"),
  requesterEmail: text("requester_email").notNull(),
  requesterName: text("requester_name"),
  requesterRole: text("requester_role"),
  facts: text("facts", { mode: "json" }).$type<CaseFacts>().notNull().default({}),
  handoverReason: text("handover_reason"),
  waitingSince: text("waiting_since"),
  remindedAt: text("reminded_at"),
  openedAt: text("opened_at").notNull(),
  closedAt: text("closed_at"),
});

export const caseMessages = sqliteTable(
  "case_messages",
  {
    caseId: integer("case_id")
      .notNull()
      .references(() => cases.id),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id),
    event: text("event", { enum: CASE_MAIL_EVENTS }).notNull(),
    details: text("details", { mode: "json" }).$type<Record<string, unknown>>(),
    asks: integer("asks", { mode: "boolean" }).notNull().default(false),
    assessment: text("assessment", { mode: "json" }).$type<Record<string, unknown>>(),
    why: text("why"),
    handledAt: text("handled_at"),
  },
  (table) => [primaryKey({ columns: [table.caseId, table.messageId] })],
);

export const outbox = sqliteTable("outbox", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  caseId: integer("case_id")
    .notNull()
    .references(() => cases.id),
  toEmail: text("to_email").notNull(),
  toName: text("to_name"),
  toRole: text("to_role").notNull(),
  purpose: text("purpose", { enum: EMAIL_PURPOSES }).notNull(),
  reminder: integer("reminder", { mode: "boolean" }).notNull().default(false),
  inReplyTo: text("in_reply_to"),
  subject: text("subject"),
  text: text("text").notNull(),
  status: text("status", { enum: OUTBOX_STATUSES }).notNull().default("queued"),
  messageId: text("message_id"),
  queuedAt: text("queued_at").notNull(),
  simQueuedAt: text("sim_queued_at"),
  sentAt: text("sent_at"),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
});

export const decisions = sqliteTable("decisions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  caseId: integer("case_id")
    .notNull()
    .references(() => cases.id),
  action: text("action", { enum: DECISION_ACTIONS }).notNull(),
  text: text("text").notNull().default(""),
  urgency: text("urgency", { enum: URGENCIES }),
  at: text("at").notNull(),
  simAt: text("sim_at"),
  takenAt: text("taken_at"),
});

export const events = sqliteTable("events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  at: text("at").notNull(),
  simAt: text("sim_at"),
  type: text("type").notNull(),
  messageId: text("message_id"),
  caseId: integer("case_id"),
  data: text("data", { mode: "json" }).$type<Record<string, unknown>>(),
  why: text("why"),
});
