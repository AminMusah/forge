import * as React from "react";
import { create } from "zustand";

import { useChatProviderStore } from "@/hooks/use-chat-provider-store";
import { DTYPES, isLocalModel, subscribeJobs, type Dtype, type JobReport } from "@/lib/browser-models";
import { quarantines, type FailureCode } from "@/lib/forge-error";
import { defaultChatModel, defaultModels } from "@/lib/models";
import { persisted } from "@/lib/persisted";
import { TASKS, type HfTask } from "@/lib/tasks";
import { BYO_CHAT_PREFIX } from "@/lib/transport-kind";
import type { Model } from "@/lib/types";

/**
 * The model catalog is derived on every read. Curated models come from
 * lib/models.ts, so a change there reaches every returning user, and only what
 * code can't know persists. Persisting whole Model objects let a stored copy of
 * a curated model outlive its fixes (9d57107).
 */

declare const openedBrand: unique symbol;
/**
 * A Hub model as it was when the user opened it, or a model from their own files.
 * Only recordOpened() makes one, and it refuses curated ids, so a curated model
 * can't be written into storage.
 */
export type OpenedModel = Omit<Model, "chatConnection" | "reasoning"> & { readonly [openedBrand]: true };

export interface Learned {
  /** Emits chain-of-thought: seeded from Hub tags, learned the first time a reply contains </think>. */
  reasoning?: true;
  /** How the model's last run in this browser ended. */
  health?: { status: "works" | "broken"; code?: FailureCode; at: string };
  /** The benchmark was offered here once, after the model's first load. */
  benchmarkOffered?: true;
}

interface PersistedModels {
  selectedId: string;
  opened: Record<string, OpenedModel>;
  learned: Record<string, Learned>;
}

const CURATED = new Set(defaultModels.map((m) => m.id));

function recordOpened(model: Model): OpenedModel | null {
  if (CURATED.has(model.id) || model.chatConnection) return null;
  const { id, name, description, task, provider, runtime, dtype, dtypes, filesId, revision } = model;
  // A local model is its saved files.
  if (isLocalModel(id) !== (filesId !== undefined)) return null;
  return { id, name, description, task, provider, runtime, dtype, dtypes, filesId, revision } as OpenedModel;
}

const isDtype = (value: unknown): value is Dtype => DTYPES.includes(value as Dtype);

/** Storage is outside the type system, so a stored model is checked before it is trusted. */
function parseOpened(stored: unknown): OpenedModel | null {
  if (typeof stored !== "object" || stored === null) return null;
  const m = stored as Record<string, unknown>;
  if (typeof m.id !== "string" || typeof m.name !== "string" || typeof m.task !== "string" || !(m.task in TASKS)) {
    return null;
  }
  return recordOpened({
    id: m.id,
    name: m.name,
    description: typeof m.description === "string" ? m.description : "",
    task: m.task as HfTask,
    provider: typeof m.provider === "string" ? m.provider : undefined,
    runtime: m.runtime === "browser" || m.runtime === "server" ? m.runtime : undefined,
    dtype: isDtype(m.dtype) ? m.dtype : undefined,
    dtypes: Array.isArray(m.dtypes) ? m.dtypes.filter(isDtype) : undefined,
    filesId: typeof m.filesId === "string" ? m.filesId : undefined,
    revision: typeof m.revision === "string" ? m.revision : undefined,
  });
}

function parseLearned(stored: unknown): Learned {
  const l = (stored ?? {}) as { reasoning?: unknown; benchmarkOffered?: unknown; health?: { status?: unknown; code?: unknown; at?: unknown } };
  const learned: Learned = {};
  if (l.reasoning === true) learned.reasoning = true;
  if (l.benchmarkOffered === true) learned.benchmarkOffered = true;
  const h = l.health;
  if ((h?.status === "works" || h?.status === "broken") && typeof h.at === "string") {
    learned.health = { status: h.status, at: h.at, ...(typeof h.code === "string" ? { code: h.code as FailureCode } : {}) };
  }
  return learned;
}

function parseModels(stored: unknown): PersistedModels {
  const s = (stored ?? {}) as { selectedId?: unknown; opened?: unknown; learned?: unknown };
  const opened: Record<string, OpenedModel> = {};
  for (const value of Object.values(s.opened ?? {})) {
    const model = parseOpened(value);
    if (model) opened[model.id] = model;
  }
  const learned: Record<string, Learned> = {};
  for (const [id, value] of Object.entries(s.learned ?? {})) learned[id] = parseLearned(value);
  return { selectedId: typeof s.selectedId === "string" ? s.selectedId : defaultChatModel.id, opened, learned };
}

/** v1 stored whole Models: drop the curated copies, keep the rest as opened, keep reasoning flags. */
function migrateV1(stored: unknown): PersistedModels {
  const v1 = (stored ?? {}) as { models?: unknown; selectedModel?: { id?: unknown } };
  const opened: Record<string, OpenedModel> = {};
  const learned: Record<string, Learned> = {};
  for (const value of Array.isArray(v1.models) ? (v1.models as unknown[]) : []) {
    const model = parseOpened(value);
    if (model) opened[model.id] = model;
    const { id, reasoning } = (value ?? {}) as { id?: unknown; reasoning?: unknown };
    if (typeof id === "string" && reasoning === true) learned[id] = { reasoning: true };
  }
  const selectedId = v1.selectedModel?.id;
  return { selectedId: typeof selectedId === "string" ? selectedId : defaultChatModel.id, opened, learned };
}

const useModelStore = create<PersistedModels>()(
  persisted<PersistedModels, PersistedModels>(() => ({ selectedId: defaultChatModel.id, opened: {}, learned: {} }), {
    name: "forge-models",
    version: 2,
    partialize: ({ selectedId, opened, learned }) => ({ selectedId, opened, learned }),
    migrate: (stored, version) => (version < 2 ? migrateV1(stored) : parseModels(stored)),
    parse: parseModels,
  })
);

/** HydrationGate calls this once, on mount. */
export function rehydrateModelStore(): Promise<void> | void {
  return useModelStore.persist.rehydrate();
}

function learn(modelId: string, update: (learned: Learned) => Learned): void {
  useModelStore.setState((s) => ({ learned: { ...s.learned, [modelId]: update(s.learned[modelId] ?? {}) } }));
}

/** What a job proves about its model in this browser, if anything. */
function healthFrom(outcome: JobReport["outcome"]): Pick<NonNullable<Learned["health"]>, "status" | "code"> | null {
  if (outcome.result === "failed") return quarantines(outcome.code) ? { status: "broken", code: outcome.code } : null;
  // A preload proves the model loads, not that it runs.
  return outcome.result === "worked" && outcome.stats?.kind !== "load" ? { status: "works" } : null;
}

// Failures only a real run reveals (an ONNX Runtime trap, a graph this GPU can't
// hold) are known to the job that hit them and nowhere else.
subscribeJobs(({ spec: { modelId }, outcome }) => {
  const health = healthFrom(outcome);
  if (!health || useModelStore.getState().learned[modelId]?.health?.status === health.status) return;
  learn(modelId, (l) => ({ ...l, health: { ...health, at: new Date().toISOString() } }));
});

export function selectModel(modelId: string): void {
  useModelStore.setState({ selectedId: modelId });
}

/** Remembers a model the user opened, from the Hub or their own files. Curated models are in the catalog already. */
export function openModel(model: Model): void {
  const record = recordOpened(model);
  // Upsert: a search result carries fresher fields (the pinned provider) than an earlier record.
  if (record) useModelStore.setState((s) => ({ opened: { ...s.opened, [record.id]: record } }));
  if (model.reasoning) markReasoning(model.id);
}

/** Points a local model at a new copy of its files. What Forge learned from the old ones no longer holds. */
export function replaceLocalModel(model: Model): void {
  forgetModel(model.id);
  openModel(model);
}

/** Forgets an opened model and what Forge learned about it. Its downloaded files stay. */
export function forgetModel(modelId: string): void {
  useModelStore.setState((s) => ({
    opened: Object.fromEntries(Object.entries(s.opened).filter(([id]) => id !== modelId)),
    learned: Object.fromEntries(Object.entries(s.learned).filter(([id]) => id !== modelId)),
  }));
}

export function markReasoning(modelId: string): void {
  if (useModelStore.getState().learned[modelId]?.reasoning) return;
  learn(modelId, (l) => ({ ...l, reasoning: true }));
}

export const benchmarkWasOffered = (modelId: string) => useModelStore.getState().learned[modelId]?.benchmarkOffered === true;

export function markBenchmarkOffered(modelId: string): void {
  if (!benchmarkWasOffered(modelId)) learn(modelId, (l) => ({ ...l, benchmarkOffered: true }));
}

export function isBroken(learned: Learned | undefined): boolean {
  return learned?.health?.status === "broken";
}

/** The synthetic model backed by a BYO chat connection, keyed by its modelId. */
function buildChatConnectionModel(modelId: string, baseURL: string | null): Model {
  let host = "your provider";
  try {
    if (baseURL) host = new URL(baseURL).host;
  } catch {
    // Keep the fallback label.
  }
  return {
    id: `${BYO_CHAT_PREFIX}${modelId}`,
    name: modelId,
    // Just the host — the picker groups this under "Your provider" already, and
    // the host is the part that says WHICH provider.
    description: host,
    task: "text-generation",
    runtime: "server",
    chatConnection: true,
  };
}

function catalogOf(opened: PersistedModels["opened"], learned: PersistedModels["learned"], connection: Model | null): Model[] {
  const withLearned = (m: Model): Model => (learned[m.id]?.reasoning ? { ...m, reasoning: true } : m);
  return [...defaultModels, ...Object.values(opened), ...(connection ? [connection] : [])].map(withLearned);
}

/**
 * A chat's pinned id resolved against a catalog.
 *
 * A BYO id resolves to the CURRENT connection whatever model it names. There is
 * only ever one BYO model, so re-pointing the connection at another model — Groq
 * to a local Ollama, say — must not orphan the chats already using it. Both BYO
 * transports already read the model from the connection at send time (the cookie
 * for /api/chat-byo, the store for LocalChatTransport), so the suffix on a
 * pinned id is a label, not an identity.
 *
 * Without this an orphaned chat resolves to no model at all and falls back to
 * the HF router — demanding a token from someone who never chose it.
 */
function resolveIn(models: Model[], modelId: string | undefined): Model | undefined {
  const exact = models.find((m) => m.id === modelId);
  if (exact) return exact;
  return modelId?.startsWith(BYO_CHAT_PREFIX) ? models.find((m) => m.chatConnection) : undefined;
}

/** The BYO-chat model derived from the chat-provider store, or null. Derived, not stored, so it can't go stale. */
function chatConnectionModel(): Model | null {
  const { hasProvider, modelId, baseURL } = useChatProviderStore.getState();
  return hasProvider && modelId ? buildChatConnectionModel(modelId, baseURL) : null;
}

/** Non-React lookup for code outside a component, such as lib/conversation.ts. */
export function modelById(modelId: string | undefined): Model | undefined {
  const { opened, learned } = useModelStore.getState();
  return resolveIn(catalogOf(opened, learned, chatConnectionModel()), modelId);
}

function useConnectionModel(): Model | null {
  const hasProvider = useChatProviderStore((s) => s.hasProvider);
  const modelId = useChatProviderStore((s) => s.modelId);
  const baseURL = useChatProviderStore((s) => s.baseURL);
  return React.useMemo(
    () => (hasProvider && modelId ? buildChatConnectionModel(modelId, baseURL) : null),
    [hasProvider, modelId, baseURL]
  );
}

function useFullCatalog(): Model[] {
  const opened = useModelStore((s) => s.opened);
  const learned = useModelStore((s) => s.learned);
  const connection = useConnectionModel();
  return React.useMemo(() => catalogOf(opened, learned, connection), [opened, learned, connection]);
}

/**
 * Curated models, the Hub models the user opened and the BYO-chat model. A model
 * that broke in this browser is left out unless `includeBroken`.
 */
export function useCatalog({ task, includeBroken = false }: { task?: HfTask; includeBroken?: boolean } = {}): Model[] {
  const all = useFullCatalog();
  const learned = useModelStore((s) => s.learned);
  return React.useMemo(
    () => all.filter((m) => (!task || m.task === task) && (includeBroken || !isBroken(learned[m.id]))),
    [all, learned, task, includeBroken]
  );
}

/** What Forge learned about each model, by id. */
export function useLearned(): Record<string, Learned> {
  return useModelStore((s) => s.learned);
}

/** A chat's pinned model, resolved like modelById but reactively. */
export function useModel(modelId: string | undefined): Model | undefined {
  const all = useFullCatalog();
  return React.useMemo(() => resolveIn(all, modelId), [all, modelId]);
}

/** The model the composer is set to. A selection that no longer resolves falls back to the local default. */
export function useSelectedModel(): Model {
  const selectedId = useModelStore((s) => s.selectedId);
  const all = useFullCatalog();
  return React.useMemo(() => resolveIn(all, selectedId) ?? defaultChatModel, [all, selectedId]);
}
