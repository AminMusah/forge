/**
 * How a model the user opened from their own files is named. The id says nothing
 * about the model, and has no owner, so it can't be a Hub repo a user made.
 */
const PREFIX = "local-model.";

export const newLocalId = (): string => `${PREFIX}${crypto.randomUUID()}`;

/** A new name for one saved copy of the model's files. Each copy gets its own because transformers.js remembers what it read under a name. */
export const newFilesId = (modelId: string): string => `${modelId}.v${Date.now().toString(36)}`;

export const isLocalModel = (id: string): boolean => id.startsWith(PREFIX);

/** The model a name in the cache belongs to: a Hub repo's own id, or the local model a saved copy is of. */
export const modelOf = (filesId: string): string => (isLocalModel(filesId) ? filesId.replace(/\.v[0-9a-z]+$/, "") : filesId);
