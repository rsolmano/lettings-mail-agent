import { ApiError, createApi } from "./api.ts";
import { cabinetRoutes } from "./cabinet/routes.ts";
import { ContactBook } from "./cases/contacts.ts";
import { CaseSteps, RETRY_AFTER_MS as STEP_RETRY_AFTER_MS } from "./cases/steps.ts";
import { RETRY_AFTER_MS, Triage } from "./cases/triage.ts";
import { type Config, ConfigError, loadConfig } from "./config.ts";
import { createLlm, type Llm } from "./llm/llm.ts";
import { MODELS } from "./llm/models.ts";
import { InboxSync, SYNC_INTERVAL_MS } from "./mail/sync.ts";
import { Outbox } from "./outbox/outbox.ts";
import { describePolicy, POLICY } from "./rules/policy.ts";
import { startServer } from "./server.ts";
import { openStore } from "./store/db.ts";
import { SubscribeError, WEBHOOK_PATH, Webhook } from "./webhook.ts";

export interface AgentOptions {
  syncIntervalMs?: number;
  llm?: Llm;
}

export async function startAgent(config: Config, { syncIntervalMs = SYNC_INTERVAL_MS, llm }: AgentOptions = {}) {
  const store = openStore(config.databasePath);
  console.log(`agent: database ${config.databasePath} is up to date`);
  console.log(`agent: policy ${describePolicy(POLICY)}`);
  console.log(`agent: models understand ${MODELS.understand} · assess ${MODELS.assess} · write ${MODELS.write}`);

  const api = createApi(config);
  const contacts = new ContactBook(api);
  const models = llm ?? createLlm(api, store);
  const outbox = new Outbox(api, store);
  const steps = new CaseSteps(contacts, models, store, STEP_RETRY_AFTER_MS, () => void outbox.trigger());
  const triage = new Triage(contacts, models, store, RETRY_AFTER_MS, () => steps.trigger());
  const inbox = new InboxSync(api, store, () => triage.trigger());
  const webhook = new Webhook(() => void inbox.trigger());
  const server = startServer(config, webhook, cabinetRoutes({ store, contacts, password: config.cabinetPassword, showEstimatedTime: config.showEstimatedTime, dist: config.cabinetDist, onDecided: () => steps.trigger(), onQueued: () => void outbox.trigger(), onResolved: () => triage.trigger() }));
  console.log(`agent: listening on http://127.0.0.1:${server.port}`);

  const stop = async () => {
    await inbox.stop();
    await triage.stop();
    await steps.stop();
    await outbox.stop();
    server.stop(true);
    store.close();
  };

  try {
    await webhook.subscribe(api, `${config.publicUrl}${WEBHOOK_PATH}`);
  } catch (error) {
    await stop();
    throw error;
  }

  await outbox.start(syncIntervalMs);
  steps.start(syncIntervalMs);
  triage.start(syncIntervalMs);
  await inbox.start(syncIntervalMs);
  return { url: server.url.origin, store, inbox, triage, steps, outbox, stop };
}

if (import.meta.main) {
  try {
    await startAgent(loadConfig());
  } catch (error) {
    const expected = error instanceof ConfigError || error instanceof ApiError || error instanceof SubscribeError;
    if (!expected) throw error;
    console.error(`agent: ${error.message}`);
    process.exit(1);
  }
}
