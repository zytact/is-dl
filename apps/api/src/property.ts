import { inspect } from 'node:util';

interface Shrinkable<T> {
  readonly value: T;
  shrinks(): Iterable<Shrinkable<T>>;
}

type Random = () => number;

export type Arbitrary<T> = (random: Random) => Shrinkable<T>;

export type Sample<A> = A extends Arbitrary<infer T> ? T : never;

const SEED = 0x15d1;
const MAX_SHRINK_ATTEMPTS = 2000;

export function mulberry32(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function mapShrinkable<T, U>(tree: Shrinkable<T>, transform: (value: T) => U): Shrinkable<U> {
  return {
    value: transform(tree.value),
    *shrinks() {
      for (const child of tree.shrinks()) yield mapShrinkable(child, transform);
    },
  };
}

function integerTree(value: number, target: number): Shrinkable<number> {
  return {
    value,
    *shrinks() {
      for (let step = value - target; step !== 0; step = Math.trunc(step / 2)) {
        yield integerTree(value - step, target);
      }
    },
  };
}

function arrayTree<T>(items: readonly Shrinkable<T>[], minLength: number): Shrinkable<T[]> {
  return {
    value: items.map((item) => item.value),
    *shrinks() {
      for (let size = items.length - minLength; size > 0; size = Math.floor(size / 2)) {
        for (let start = 0; start + size <= items.length; start += size) {
          yield arrayTree(items.toSpliced(start, size), minLength);
        }
      }
      for (const [i, item] of items.entries()) {
        for (const child of item.shrinks()) yield arrayTree(items.with(i, child), minLength);
      }
    },
  };
}

function recordTree(fields: ReadonlyMap<string, Shrinkable<unknown>>): Shrinkable<object> {
  return {
    value: Object.fromEntries([...fields].map(([key, field]) => [key, field.value])),
    *shrinks() {
      for (const [key, field] of fields) {
        for (const child of field.shrinks()) yield recordTree(new Map(fields).set(key, child));
      }
    },
  };
}

export function integer(min: number, max: number): Arbitrary<number> {
  const target = Math.min(Math.max(0, min), max);
  return (random) => integerTree(min + Math.floor(random() * (max - min + 1)), target);
}

export function map<T, U>(arbitrary: Arbitrary<T>, transform: (value: T) => U): Arbitrary<U> {
  return (random) => mapShrinkable(arbitrary(random), transform);
}

export function constantFrom<const T extends readonly unknown[]>(
  ...values: T
): Arbitrary<T[number]> {
  return map(integer(0, values.length - 1), (index) => values[index]);
}

export const boolean: Arbitrary<boolean> = constantFrom(false, true);

function withSimplerAlternatives<T>(
  tree: Shrinkable<T>,
  simpler: readonly Arbitrary<T>[],
): Shrinkable<T> {
  return {
    value: tree.value,
    *shrinks() {
      for (const [index, alternative] of simpler.entries()) yield alternative(mulberry32(index));
      yield* tree.shrinks();
    },
  };
}

export function oneOf<Options extends readonly Arbitrary<unknown>[]>(
  ...options: Options
): Arbitrary<Sample<Options[number]>> {
  const alternatives = options as readonly Arbitrary<Sample<Options[number]>>[];
  return (random) => {
    const chosen = Math.floor(random() * alternatives.length);
    return withSimplerAlternatives(alternatives[chosen]!(random), alternatives.slice(0, chosen));
  };
}

export function optional<T>(arbitrary: Arbitrary<T>): Arbitrary<T | undefined> {
  return oneOf(constantFrom(undefined), arbitrary);
}

export function array<T>(
  item: Arbitrary<T>,
  { minLength = 0, maxLength = 10 }: { minLength?: number; maxLength?: number } = {},
): Arbitrary<T[]> {
  const length = integer(minLength, maxLength);
  return (random) =>
    arrayTree(
      Array.from({ length: length(random).value }, () => item(random)),
      minLength,
    );
}

export function string(
  piece: Arbitrary<string>,
  bounds: { minLength?: number; maxLength?: number } = {},
): Arbitrary<string> {
  return map(array(piece, bounds), (pieces) => pieces.join(''));
}

export function record<Shape extends Record<string, Arbitrary<unknown>>>(
  shape: Shape,
): Arbitrary<{ [K in keyof Shape]: Sample<Shape[K]> }> {
  return (random) =>
    mapShrinkable(
      recordTree(new Map(Object.entries(shape).map(([key, field]) => [key, field(random)]))),
      (value) => value as { [K in keyof Shape]: Sample<Shape[K]> },
    );
}

type Outcome = { failed: false } | { failed: true; error: unknown };

async function attempt<T>(property: (value: T) => unknown, value: T): Promise<Outcome> {
  try {
    await property(value);
    return { failed: false };
  } catch (error) {
    return { failed: true, error };
  }
}

async function shrink<T>(
  tree: Shrinkable<T>,
  error: unknown,
  property: (value: T) => unknown,
): Promise<{ value: T; error: unknown; steps: number }> {
  let smallest = { tree, error };
  let steps = 0;
  let attempts = 0;
  let improved = true;
  while (improved && attempts < MAX_SHRINK_ATTEMPTS) {
    improved = false;
    for (const child of smallest.tree.shrinks()) {
      if (++attempts > MAX_SHRINK_ATTEMPTS) break;
      const outcome = await attempt(property, child.value);
      if (outcome.failed) {
        smallest = { tree: child, error: outcome.error };
        steps++;
        improved = true;
        break;
      }
    }
  }
  return { value: smallest.tree.value, error: smallest.error, steps };
}

export async function forAll<T>(
  arbitrary: Arbitrary<T>,
  property: (value: T) => void | Promise<void>,
  { runs = 100, concurrency = 1 }: { runs?: number; concurrency?: number } = {},
): Promise<void> {
  const random = mulberry32(SEED);
  for (let done = 0; done < runs; done += concurrency) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(concurrency, runs - done) }, async (_, i) => {
        const tree = arbitrary(random);
        return { run: done + i + 1, tree, outcome: await attempt(property, tree.value) };
      }),
    );
    const failure = batch.find(({ outcome }) => outcome.failed);
    if (!failure?.outcome.failed) continue;
    const { run, tree, outcome } = failure;
    const shrunk = await shrink(tree, outcome.error, property);
    const reason = shrunk.error instanceof Error ? shrunk.error.message : String(shrunk.error);
    throw new Error(
      `Property failed on run ${run} of ${runs}. Shrunk in ${shrunk.steps} steps to:\n${inspect(shrunk.value, { depth: null })}\n\n${reason}`,
      { cause: shrunk.error },
    );
  }
}
