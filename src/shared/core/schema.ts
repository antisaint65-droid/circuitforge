/**
 * A small runtime schema. Each shared model is declared once with these
 * helpers; `Infer` derives its TypeScript type, so the compile-time type and
 * the check applied to stored or imported files cannot drift apart.
 *
 * `check` drops unknown keys, which suits settings. `checkStrict` reports them
 * instead, and is what project documents use: dropping a field nobody
 * recognised would lose someone's work without telling them.
 */
export interface Schema<T> {
  readonly parse: (input: unknown, path: string, issues: string[], unknown?: string[]) => T;
  /** The same verdict as `checkStrict`, and nothing else: no messages and no copy, so it is many times faster. */
  readonly accepts: (input: unknown) => boolean;
  readonly isOptional?: boolean;
}
export interface OptionalSchema<T> extends Schema<T | undefined> {
  readonly isOptional: true;
}
export type Infer<S> = S extends Schema<infer T> ? T : never;

type Shape = Record<string, Schema<unknown>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: S[K] extends OptionalSchema<unknown> ? K : never }[keyof S];
type ObjectOf<S extends Shape> = { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & {
  [K in OptionalKeys<S>]?: Infer<S[K]>;
} extends infer O
  ? { [K in keyof O]: O[K] }
  : never;

function primitive<T>(what: string, test: (input: unknown) => boolean): Schema<T> {
  return {
    accepts: test,
    parse(input, path, issues) {
      if (!test(input)) issues.push(`${path || 'value'}: expected ${what}`);
      return input as T;
    },
  };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const str = primitive<string>('text', (v) => typeof v === 'string');
export const bool = primitive<boolean>('true or false', (v) => typeof v === 'boolean');
export const num = primitive<number>('a finite number', (v) => Number.isFinite(v));
export const int = primitive<number>('a whole number', (v) => Number.isSafeInteger(v));
export const positiveInt = primitive<number>(
  'a whole number above zero',
  (v) => Number.isSafeInteger(v) && (v as number) > 0,
);

/** Binary and numeric arrays, for records kept in IndexedDB. JSON cannot carry them, so projects must not use them. */
export const bytes = primitive<Uint8Array>('binary data', (v) => v instanceof Uint8Array);
export const floats = primitive<Float64Array>('a number array', (v) => v instanceof Float64Array);

export function oneOf<const V extends readonly (string | number)[]>(...values: V): Schema<V[number]> {
  return primitive(`one of ${values.join(', ')}`, (v) => (values as readonly unknown[]).includes(v));
}

export function optional<T>(inner: Schema<T>): OptionalSchema<T> {
  return {
    isOptional: true,
    accepts: (input) => input === undefined || inner.accepts(input),
    parse: (input, path, issues, unknown) =>
      input === undefined ? undefined : inner.parse(input, path, issues, unknown),
  };
}

export function nullable<T>(inner: Schema<T>): Schema<T | null> {
  return {
    accepts: (input) => input === null || inner.accepts(input),
    parse: (input, path, issues, unknown) => (input === null ? null : inner.parse(input, path, issues, unknown)),
  };
}

export function list<T>(item: Schema<T>): Schema<T[]> {
  return {
    accepts(input) {
      if (!Array.isArray(input)) return false;
      // A hole in a list is passed over, as `parse` does.
      return input.every((entry) => item.accepts(entry));
    },
    parse(input, path, issues, unknown) {
      if (!Array.isArray(input)) {
        issues.push(`${path || 'value'}: expected a list`);
        return [];
      }
      return input.map((entry, i) => item.parse(entry, `${path}[${i}]`, issues, unknown));
    },
  };
}

export function record<T>(value: Schema<T>): Schema<Record<string, T>> {
  return {
    accepts: (input) => isObject(input) && Object.keys(input).every((key) => key === '__proto__' || value.accepts(input[key])),
    parse(input, path, issues, unknown) {
      if (!isObject(input)) {
        issues.push(`${path || 'value'}: expected an object`);
        return {};
      }
      const entries = Object.entries(input).filter(([key]) => key !== '__proto__');
      return Object.fromEntries(entries.map(([key, v]) => [key, value.parse(v, `${path}.${key}`, issues, unknown)]));
    },
  };
}

export function object<S extends Shape>(shape: S): Schema<ObjectOf<S>> & { readonly shape: S } {
  const fields = Object.entries(shape);
  return {
    shape,
    accepts(input) {
      if (!isObject(input)) return false;
      for (const [key, schema] of fields) if (!schema.accepts(input[key])) return false;
      for (const key in input) if (!Object.hasOwn(shape, key) && Object.hasOwn(input, key)) return false;
      return true;
    },
    parse(input, path, issues, unknown) {
      const out: Record<string, unknown> = {};
      if (!isObject(input)) {
        issues.push(`${path || 'value'}: expected an object`);
        return out as ObjectOf<S>;
      }
      for (const [key, schema] of Object.entries(shape)) {
        const value = schema.parse(input[key], path ? `${path}.${key}` : key, issues, unknown);
        if (value !== undefined) out[key] = value;
      }
      for (const key of Object.keys(input)) {
        if (!Object.hasOwn(shape, key)) unknown?.push(path ? `${path}.${key}` : key);
      }
      return out as ObjectOf<S>;
    },
  };
}

export function check<T>(schema: Schema<T>, input: unknown): { ok: true; value: T } | { ok: false; error: string[] } {
  const issues: string[] = [];
  const value = schema.parse(input, '', issues);
  return issues.length ? { ok: false, error: issues } : { ok: true, value };
}

/**
 * What `checkStrict` would find, without the checked copy it also makes. For
 * data that is kept as it is, which is every edit and every save. Everything is
 * looked at every time; nothing is remembered that could go out of date.
 */
export function strictProblems(schema: Schema<unknown>, input: unknown, path = ''): string[] {
  if (schema.accepts(input)) return [];
  const checked = checkStrict(schema, input, path);
  // The two never disagree, and tests hold them to it. If they ever did, the data must not pass.
  return checked.ok ? [`${path || 'value'}: could not be confirmed as valid`] : checked.error;
}

export function checkStrict<T>(
  schema: Schema<T>,
  input: unknown,
  path = '',
): { ok: true; value: T } | { ok: false; error: string[] } {
  const issues: string[] = [];
  const unknown: string[] = [];
  const value = schema.parse(input, path, issues, unknown);
  issues.push(...unknown.map((key) => `${key}: not a field this version knows`));
  return issues.length ? { ok: false, error: issues } : { ok: true, value };
}
