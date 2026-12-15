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
export function calculate(expressions) {
  if (!Array.isArray(expressions) || !expressions.length || expressions.length > 16)
    throw Error('Use 1–16 expressions.');
  return expressions.map((expr) => {
    if (typeof expr !== 'string' || expr.length > 512)
      throw Error('Use at most 512 characters per expression.');
    const stack = [];
    for (const token of expr.trim().split(/\s+/)) {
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
      'Design-only approximate arithmetic. Postfix, binary + - * / ^ choose (n k choose). Use alone; results are not product verification.',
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
        turn.calcCall !== id ||
        turn.version !== (s.goalVersion || 0) ||
        turn.inspectFirst ||
        turn.cutout ||
        signal?.aborted
      )
        throw Error('Only available during the active design.');
      delete turn.calcCall;
      return {
        content: [
          {
            type: 'text',
            text: 'Approximate results in input order: ' + JSON.stringify(calculate(input.expressions)),
          },
        ],
        details: {},
      };
    },
  };
}
