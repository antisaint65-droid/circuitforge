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
    parse: (input, path, issues, unknown) =>
      input === undefined ? undefined : inner.parse(input, path, issues, unknown),
  };
}

export function nullable<T>(inner: Schema<T>): Schema<T | null> {
  return {
    parse: (input, path, issues, unknown) => (input === null ? null : inner.parse(input, path, issues, unknown)),
  };
}

export function list<T>(item: Schema<T>): Schema<T[]> {
  return {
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
  return {
    shape,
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
