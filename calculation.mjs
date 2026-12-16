// A bounded arithmetic stack, not a language interpreter. No variables, calls,
// paths, I/O, dynamic code, or ambient capabilities. Results are not receipts.
export const calcName = 'loop_calc';
function choose(n, k) {
  if (!Number.isInteger(n) || !Number.isInteger(k) || n < 0 || n > 1000 || k < 0 || k > n)
    throw Error('choose requires integers 0 <= k <= n <= 1000');
  let result = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) result = (result * (n - i + 1)) / i;
  return result;
}
const ops = new Map([
  ['+', (a, b) => a + b],
  ['-', (a, b) => a - b],
  ['*', (a, b) => a * b],
  ['/', (a, b) => a / b],
  ['^', (a, b) => a ** b],
  ['choose', choose],
]);
// Uniform sampling without replacement. Rewards are indexed by number of
// hits (including zero); the final index is the number of marked items.
export function sample(population, draws, trials, rewards) {
  const marks = rewards.length - 1;
  if (
    ![population, draws, trials].every(Number.isSafeInteger) ||
    population < 1 ||
    population > 1000 ||
    draws < 1 ||
    draws > population ||
    trials < 1 ||
    marks < 1 ||
    marks > Math.min(population, 64) ||
    rewards.some((v) => !Number.isFinite(v) || Math.abs(v) > 1e12)
  )
    throw Error(
      'Use sample population draws trials reward0 reward1 ... rewardN (population <=1000, N <=64).',
    );
  const denominator = choose(population, marks);
  const probs = rewards.map((_, k) =>
    k > draws || marks - k > population - draws
      ? 0
      : (choose(draws, k) * choose(population - draws, marks - k)) / denominator,
  );
  const sum = (fn) => probs.reduce((a, p, k) => a + p * fn(rewards[k]), 0);
  const mean = sum((x) => x),
    variance = sum((x) => (x - mean) ** 2);
  return {
    mean,
    positive: sum((x) => Number(x > 0)),
    allHits: probs.at(-1),
    standardError: Math.sqrt(variance / trials),
  };
}
export function calculate(expressions) {
  if (!Array.isArray(expressions) || !expressions.length || expressions.length > 16)
    throw Error('Use 1–16 expressions.');
  return expressions.map((expr) => {
    if (typeof expr !== 'string' || expr.length > 512)
      throw Error('Use at most 512 characters per expression.');
    if (/^sample\s/i.test(expr.trim())) {
      const [n, d, t, ...values] = expr.trim().split(/\s+/).slice(1).map(Number);
      return sample(n, d, t, values);
    }
    const stack = [];
    const normalized = expr.replace(/\bchoose\(\s*(\d+)\s*,\s*(\d+)\s*\)/gi, ' $1 $2 choose ');
    for (const token of normalized.trim().split(/\s+/)) {
      if (/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(token)) stack.push(Number(token));
      else if (ops.has(token) && stack.length >= 2) {
        const b = stack.pop();
        stack.push(ops.get(token)(stack.pop(), b));
      } else throw Error('Use postfix numbers and binary operators, e.g. 5 2 choose or 4 3 * 2 +.');
      if (!Number.isFinite(stack.at(-1))) throw Error('Nonfinite result. Check denominator and scale.');
    }
    if (stack.length !== 1) throw Error('Each expression must yield one value.');
    return stack[0];
  });
}
export function calcTool(active) {
  return {
    name: calcName,
    label: 'Check design arithmetic',
    defaultActive: false,
    exposure: 'model-only',
    executionMode: 'sequential',
    description:
      'Design arithmetic: postfix + - * / ^ and n k choose or choose(n,k). For sampling without replacement: sample population draws trials reward0 reward1 ... rewardN (N marked items; returns mean, probability positive, all-hit probability, standard error for independent trials). Batch up to 16 expressions. No scripts or verification credit.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['expressions'],
      properties: {
        expressions: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'string', maxLength: 512 } },
      },
    },
    async execute(id, input, signal) {
      const { s, turn } = active();
      if (
        !s?.design ||
        !turn?.calc ||
        !id ||
        !(turn.calcCalls?.has(id) || turn.calcCall === id) ||
        turn.version !== (s.goalVersion || 0) ||
        turn.inspectFirst ||
        turn.cutout ||
        signal?.aborted
      )
        throw Error('Only available during the active design.');
      turn.calcCalls?.delete(id);
      delete turn.calcCall;
      if (!Array.isArray(input.expressions) || input.expressions.length < 1 || input.expressions.length > 16)
        throw Error('Use 1–16 expressions.');
      const values = input.expressions.map((expr, i) => {
        try {
          return calculate([expr])[0];
        } catch (error) {
          return { expression: i + 1, error: error.message };
        }
      });
      // Useful arithmetic is investigation, not an idle batch or product proof.
      // Bound relief per dispatch and ignore repeats and failed expressions.
      if (turn.watch) {
        turn.watch.stats.calls++;
        const known = (turn.calculations ??= new Set());
        for (const [i, value] of values.entries()) {
          if (value?.error || known.size >= 32) continue;
          const key = input.expressions[i].trim().replace(/\s+/g, ' ');
          if (known.has(key)) continue;
          known.add(key);
          turn.watch.batch.observed = true;
        }
      }
      return {
        content: [
          {
            type: 'text',
            text:
              'Approximate results in input order: ' +
              JSON.stringify(values) +
              (values.some((v) => v?.error)
                ? ' Correct only errors. Example: choose(20,2) choose(80,2) / 4 * . Do not repeat successful calculations.'
                : ''),
          },
        ],
        details: {},
      };
    },
  };
}
