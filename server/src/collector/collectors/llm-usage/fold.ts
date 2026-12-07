import { MAX_MODEL_SUBJECTS } from "./metrics";

/** One (model, provider) row of Switchyard's 7-day token spend, summed over its daily points. */
export interface ModelRow {
  model: string;
  provider: string;
  /** Input plus output only: cache tokens are never counted (Switchyard SWY-319). */
  tokens: number;
  costUsd: number;
}

export interface FoldedModel {
  /** The name as recorded, or "other". */
  name: string;
  provider: string;
  tokens: number;
  unpriced: boolean;
  /** Only on `other`: how many models it holds. */
  folded?: number;
  /** Only on `other`: at least one folded model is unpriced. */
  containsUnpriced?: boolean;
}

export interface Folded {
  models: FoldedModel[];
  /** Distinct model names whose cost summed to $0 over tokens > 0, folded ones included. */
  unpricedCount: number;
  /** Input plus output over every row; the denominator of the shares. */
  totalTokens: number;
}

/**
 * The privacy allow-list for a model name. A name is data from Switchyard's tables, and a field
 * that can hold free text could one day hold a ticket key or a session id: anything that is not
 * plainly a model id is folded into `other` rather than stored as a subject.
 */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,79}$/;
const TICKET_KEY = /^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
export function isPlainModelName(name: string): boolean {
  return MODEL_NAME.test(name) && !TICKET_KEY.test(name) && !UUID.test(name);
}

/**
 * The unpriced rule (docs/collectors/llm-usage.md): no endpoint says a model has no list price, so a
 * model is flagged when it moved tokens and Switchyard's own cost for it sums to exactly $0.
 * Wrong in two known directions: a model priced at $0 is flagged (false positive), and a model
 * priced for only part of the window is not (false negative).
 */
export const isUnpriced = (tokens: number, costUsd: number): boolean => tokens > 0 && costUsd === 0;

/**
 * Rank by tokens and cap the stored subjects at 8, the `other` fold included. An unpriced model is
 * never folded while the cap allows, so its tag survives; if unpriced models alone exceed the
 * slots the excess folds and `other` says so. A name that fails the allow-list is always folded.
 */
export function foldModels(rows: readonly ModelRow[]): Folded {
  // One subject per name: the same model through two providers is one row, unpriced if any is.
  const byName = new Map<string, { tokens: number; providers: Set<string>; unpriced: boolean }>();
  let totalTokens = 0;
  for (const r of rows) {
    totalTokens += r.tokens;
    const m = byName.get(r.model) ?? { tokens: 0, providers: new Set<string>(), unpriced: false };
    m.tokens += r.tokens;
    m.providers.add(r.provider);
    m.unpriced ||= isUnpriced(r.tokens, r.costUsd);
    byName.set(r.model, m);
  }
  const all = [...byName.entries()]
    .filter(([, m]) => m.tokens > 0)
    .map(([name, m]) => ({
      name,
      tokens: m.tokens,
      unpriced: m.unpriced,
      provider: m.providers.size === 1 ? [...m.providers][0]! : "multiple",
    }))
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  const unpricedCount = all.filter((m) => m.unpriced).length;

  const named = all.filter((m) => isPlainModelName(m.name));
  const forced = all.filter((m) => !isPlainModelName(m.name));
  // The `other` slot is only needed when something does not fit.
  const slots =
    named.length + (forced.length > 0 ? 1 : 0) <= MAX_MODEL_SUBJECTS
      ? named.length
      : MAX_MODEL_SUBJECTS - 1;
  const keep = new Set<string>();
  for (const m of named.filter((m) => m.unpriced)) {
    if (keep.size < slots) keep.add(m.name);
  }
  for (const m of named) {
    if (keep.size < slots) keep.add(m.name);
  }
  const kept = named.filter((m) => keep.has(m.name));
  const rest = [...named.filter((m) => !keep.has(m.name)), ...forced];

  const models: FoldedModel[] = kept.map(({ name, provider, tokens, unpriced }) => ({
    name,
    provider,
    tokens,
    unpriced,
  }));
  if (rest.length > 0) {
    const containsUnpriced = rest.some((m) => m.unpriced);
    models.push({
      name: "other",
      provider: "multiple",
      tokens: rest.reduce((s, m) => s + m.tokens, 0),
      unpriced: false,
      folded: rest.length,
      ...(containsUnpriced ? { containsUnpriced: true } : {}),
    });
  }
  return { models, unpricedCount, totalTokens };
}
