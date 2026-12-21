import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INSTRUCTION_LIMIT,
  INSTRUCTION_WARN_THRESHOLD,
  parseJavapOutput,
  evaluateBudget,
} from '../scripts/check-tv-method-budget.mjs';

test('TV method instruction limit stays at 18590 and warns near it', () => {
  assert.equal(INSTRUCTION_LIMIT, 18590);
  assert.ok(INSTRUCTION_WARN_THRESHOLD < INSTRUCTION_LIMIT);
  const ok = evaluateBudget([{ className: 'TvApp$1', method: 'invoke', instructions: 15829 }]);
  assert.equal(ok.ok, true);
  const near = evaluateBudget([{ className: 'TvApp$1', method: 'invoke', instructions: INSTRUCTION_WARN_THRESHOLD }]);
  assert.equal(near.ok, false);
  assert.match(near.errors.join('\n'), /near|接近|剩余/i);
  const over = evaluateBudget([{ className: 'TvApp$1', method: 'invoke', instructions: INSTRUCTION_LIMIT + 1 }]);
  assert.equal(over.ok, false);
  assert.match(over.errors.join('\n'), /18590/);
});

test('javap output parser counts method bytecode instructions', () => {
  const sample = [
    '  public final void invoke(androidx.compose.runtime.Composer, int);',
    '  Code:',
    '     0: aload_0',
    '     1: invokevirtual #12',
    '     4: return',
    '  private final void helper();',
    '  Code:',
    '     0: return',
  ].join('\n');
  const parsed = parseJavapOutput(sample);
  assert.deepEqual(parsed, [
    { method: 'invoke', instructions: 3 },
    { method: 'helper', instructions: 1 },
  ]);
});
