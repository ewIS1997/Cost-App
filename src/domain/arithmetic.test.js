import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateArithmeticExpression, toExcelArithmeticExpression } from './arithmetic.js'

test('evaluates arithmetic with precedence, parentheses, unary signs, and decimals', () => {
  assert.deepEqual(evaluateArithmeticExpression('12.5 * 4'), { value: 50, error: null })
  assert.equal(evaluateArithmeticExpression('(12 + 3) * 2').value, 30)
  assert.equal(evaluateArithmeticExpression('2 + 3 * 4').value, 14)
  assert.equal(evaluateArithmeticExpression('-5 * +2').value, -10)
  assert.equal(evaluateArithmeticExpression('=.5 + 1.5').value, 2)
  assert.equal(evaluateArithmeticExpression('1,200 / 3').value, 400)
})

test('supports implicit multiplication before parenthesized expressions', () => {
  assert.equal(evaluateArithmeticExpression('5(30+12)').value, 210)
  assert.equal(evaluateArithmeticExpression('5 (30 + 12)').value, 210)
  assert.equal(evaluateArithmeticExpression('(2+3)(4+1)').value, 25)
  assert.equal(evaluateArithmeticExpression('2+5(3+1)').value, 22)
  assert.ok(evaluateArithmeticExpression('2 3').error)
})

test('accepts ordinary numbers and blank input', () => {
  assert.equal(evaluateArithmeticExpression('250.75').value, 250.75)
  assert.deepEqual(evaluateArithmeticExpression('  '), { value: null, error: null })
})

test('rejects malformed expressions, division by zero, non-finite and out-of-range results', () => {
  const overflowing = `1e12${' * 1e12'.repeat(30)}`
  for (const input of ['1 +', '2 ** 3', '2 + (3', '1 / 0', overflowing, '1e12 * 1e12', '1000000000001', '1,2 + 3']) {
    assert.ok(evaluateArithmeticExpression(input).error, `Expected ${input} to be rejected`)
  }
})

test('compiles only valid app arithmetic into equivalent Excel expressions', () => {
  for (const [input, formula, value] of [
    ['2(3+4)', '2*(3+4)', 14],
    ['(2+3)(4+1)', '(2+3)*(4+1)', 25],
    ['1,250+50', '1250+50', 1300],
    ['=-(2+3)*4', '-(2+3)*4', -20],
    ['1e3/2', '1e3/2', 500],
    ['1/2(3)', '1/2*(3)', 1.5],
  ]) assert.deepEqual(toExcelArithmeticExpression(input), { formula, value, error: null })
  for (const input of ['=SUM(1)', 'A1+2', '2;HACK()', '1/0', '=']) {
    assert.ok(toExcelArithmeticExpression(input).error, `${input} must not become an Excel formula`)
  }
})
