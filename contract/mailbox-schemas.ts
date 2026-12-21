const text = { type: "string" };
const textOrNull = { type: ["string", "null"] };
const list = (items: object) => ({ type: "array", items });
const reference = (name: string) => ({ $ref: `#/definitions/${name}` });
const oneOf = (...values: string[]) => ({ enum: values });

function shape(properties: Record<string, object>, optional: string[] = []) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties).filter((key) => !optional.includes(key)),
  };
}

export const mailboxSchema = {
  $id: "mailbox-schemas",
  definitions: {
    Address: shape({ email: text, name: text }, ["name"]),
    Message: shape({
      id: text,
      thread_id: text,
      direction: oneOf("inbound", "outbound"),
      from: reference("Address"),
      to: list(reference("Address")),
      cc: list(reference("Address")),
      subject: text,
      text,
      date: text,
      in_reply_to: textOrNull,
      headers: shape({ message_id: text, in_reply_to: textOrNull, references: list(text) }),
    }),
    MessageList: shape({ messages: list(reference("Message")), next_cursor: textOrNull, cursor: text }),
    Error: shape({ error: shape({ code: text, message: text, type: text }, ["type"]) }),
    Subscription: shape({ id: text, url: text, secret: text, created_at: text }),
    Subscribed: shape({
      subscription: reference("Subscription"),
      ping: shape({ delivered: { type: "boolean" }, http_status: { type: ["integer", "null"] }, error: textOrNull }),
    }),
    CurrentSubscription: shape({ subscription: { anyOf: [reference("Subscription"), { type: "null" }] } }),
    WebhookPayload: shape({
      id: text,
      type: oneOf("ping", "message.received"),
      created_at: text,
      data: shape({ message_id: text, thread_id: text }, ["message_id", "thread_id"]),
    }),
    Property: shape({
      id: text,
      address: text,
      approval_limit: shape({ amount: { type: "number" }, currency: text }),
    }),
    Contact: shape({
      email: text,
      name: text,
      role: oneOf("tenant", "landlord", "contractor"),
      phone: textOrNull,
      properties: list(reference("Property")),
      trades: list(text),
    }),
    ContactList: shape({ contacts: list(reference("Contact")) }),
  },
};
