import { Hand, Send } from "lucide-react";
import { useState } from "react";
import type { CaseDetail } from "../../../agent/cabinet/routes.ts";
import { AGENCY_NAME } from "../../agency.ts";
import { ActionForm, Panel } from "../../components/Detail.tsx";
import { Button } from "../../components/ui/button.tsx";
import { capitalised } from "../../format.ts";

const field = "mt-2 w-full rounded-md border bg-white px-3 py-2 text-sm font-normal shadow-xs focus-visible:ring-2";
const hint = "text-muted-foreground mt-1.5 text-[12.5px]";

export function CaseActions({ view }: { view: CaseDetail }) {
  const path = `/cases/${view.id}`;
  const [recipient, setRecipient] = useState(view.recipients[0]?.email ?? "");
  if (view.control === "agent" && view.stage === "closed") {
    return (
      <Panel title="Closed">
        <p>The agent answers new mail about this case and reopens it for you if something needs doing.</p>
      </Panel>
    );
  }
  const taken = view.control === "taken_over";
  return (
    <fieldset className="min-w-0 space-y-4 disabled:opacity-60">
      {taken ? (
        <>
          <Panel title="Write as the agency">
            <ActionForm action={`${path}/send`}>
              <label className="block font-medium">
                To
                <select required name="to" className={field} value={recipient} onChange={(event) => setRecipient(event.target.value)}>
                  {view.recipients.map((r) => (
                    <option key={r.email} value={r.email}>
                      {r.name} · {r.note}
                    </option>
                  ))}
                </select>
              </label>
              <p className={hint}>{recipient}</p>
              <label className="mt-4 block font-medium">
                Email
                <textarea required className={field} name="email" rows={8} defaultValue={`Hello,\n\n\n\n${AGENCY_NAME}`} />
              </label>
              <p className={hint}>Spend above the limit needs written landlord approval. Don’t send personal data to an unconfirmed address.</p>
              <Button className="mt-4 w-full">
                <Send />
                Send
              </Button>
            </ActionForm>
          </Panel>
          <details className="rounded-xl border bg-white p-4 shadow-sm">
            <summary className="cursor-pointer font-medium">Return to the agent</summary>
            <div className="mt-4">
              <Decision view={view} />
            </div>
          </details>
          <ActionForm action={`${path}/close`}>
            <Button variant="outline" className="w-full">
              Close the case
            </Button>
          </ActionForm>
        </>
      ) : (
        <Panel title={view.control === "agent" ? "With the agent" : "Your decision"}>
          {view.control === "agent" ? (
            <p>{view.failed ? "The agent could not move this case forward." : "The agent is working on this case."}</p>
          ) : (
            <Decision view={view} />
          )}
          <div className="border-t pt-4">
            <ActionForm action={`${path}/take-over`}>
              <Button variant="outline" className="w-full">
                <Hand />
                Take over and write yourself
              </Button>
            </ActionForm>
            <p className={hint}>The agent stops writing until you return or close the case.</p>
          </div>
        </Panel>
      )}
    </fieldset>
  );
}

function Decision({ view }: { view: CaseDetail }) {
  const [reply, setReply] = useState(false);
  return (
    <ActionForm action={`/cases/${view.id}/return`}>
      <fieldset className="space-y-2">
        <legend className="mb-2 font-medium">How should the agent continue?</legend>
        {view.choices.offered.map((choice) => (
          <label
            key={choice.action}
            className="flex cursor-pointer gap-3 rounded-lg border p-3 hover:bg-zinc-50 has-checked:border-primary has-checked:ring-1 has-checked:ring-primary"
          >
            <input
              className="mt-0.5 size-4 shrink-0 accent-black"
              type="radio"
              name="action"
              required
              value={choice.action}
              onChange={() => setReply(choice.action === "reply_and_close")}
            />
            <span className="font-medium">
              {choice.label}
              <small className="text-muted-foreground mt-0.5 block text-[12.5px] font-normal">{choice.detail}</small>
            </span>
          </label>
        ))}
        {view.choices.unavailable.map((choice) => (
          <p className="text-muted-foreground rounded-lg border border-dashed bg-zinc-50 p-2 text-xs" key={choice.action}>
            <strong>{choice.label}</strong> unavailable: {choice.whyNot}.
          </p>
        ))}
      </fieldset>
      <label className="mt-4 block font-medium">
        Your instructions <span className="text-muted-foreground text-xs font-normal">{reply ? "Required" : "Optional"}</span>
        <textarea
          className={field}
          name="text"
          required={reply}
          rows={3}
          placeholder={reply ? "What should the agent tell them?" : "What else should the agent know?"}
        />
      </label>
      <fieldset className="mt-3">
        <legend className="mb-2 font-medium">Urgency</legend>
        <div className="bg-muted flex rounded-lg p-1">
          {(["emergency", "urgent", "routine"] as const).map((urgency) => (
            <label
              key={urgency}
              className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-md p-1.5 text-xs font-medium has-checked:bg-white has-checked:shadow-sm has-focus-visible:ring-2"
            >
              <input className="sr-only" type="radio" name="urgency" value={urgency} defaultChecked={urgency === view.urgency} />
              <span
                className={`size-2 rounded-full ${urgency === "emergency" ? "bg-red-600" : urgency === "urgent" ? "bg-amber-500" : "bg-zinc-400"}`}
              />
              {capitalised(urgency)}
            </label>
          ))}
        </div>
        {view.urgency === "emergency" && <p className={hint}>Only you can lower an emergency.</p>}
      </fieldset>
      <Button className="mt-4 w-full">Return to the agent</Button>
    </ActionForm>
  );
}
