import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeHistory } from '../src/history.mjs';

const record = (date, hour, branch, code, sourceId, kg = 1, amount = 10) => ({ date, hour, branch, code, sourceId, kg, amount, ticket: null });
const fixture = () => [
  record('2026-03-04', 15, '001', 'A', 'source-a'),
  record('2025-12-31', 0, '002', 'B', 'source-b'),
  record('2026-01-02', null, '003', 'C', 'source-a', null, 30),
  record('2026-03-04', 15, '003', 'A', 'source-a', 4, null),
  record('2026-01-02', 9, '001', 'A', 'source-b'),
];

test('global coverage counts calendar dates uniquely across branches and years', () => {
  assert.deepEqual(summarizeHistory(fixture()).summary, {
    rows: 5, first: '2025-12-31', last: '2026-03-04', yearsCount: 2, monthsCount: 3,
    daysCount: 3, hoursCount: 3, missingHourRows: 1, missingKgRows: 1, missingAmountRows: 1,
    productsCount: 3, branchesCount: 3,
  });
});

test('years and months are chronological and do not fill missing periods', () => {
  const result = summarizeHistory(fixture());
  assert.deepEqual(result.years, [
    { year: 2025, rows: 1, months: [12], days: 1, hours: [0], first: '2025-12-31', last: '2025-12-31' },
    { year: 2026, rows: 4, months: [1, 3], days: 2, hours: [9, 15], first: '2026-01-02', last: '2026-03-04' },
  ]);
  assert.deepEqual(result.months.map(m => m.period), ['2025-12', '2026-01', '2026-03']);
  assert.deepEqual(result.months[1], { period: '2026-01', year: 2026, month: 1, rows: 2, days: 1, hours: [9], first: '2026-01-02', last: '2026-01-02' });
  assert.equal(result.months.some(m => m.period === '2026-02'), false);
});

test('midnight is a valid observed hour and missing hours do not generate midnight rows', () => {
  const result = summarizeHistory(fixture());
  assert.deepEqual(result.hours, [ { hour: 0, rows: 1, days: 1 }, { hour: 9, rows: 1, days: 1 }, { hour: 15, rows: 2, days: 1 } ]);
  assert.deepEqual(summarizeHistory([record('2026-01-01', null, '001', 'A', 'a')]).hours, []);
});

test('branch coverage retains each branch dates without adding phantom branches', () => {
  const result = summarizeHistory(fixture());
  assert.deepEqual(result.branches[0], { branch: '001', rows: 2, days: 2, first: '2026-01-02', last: '2026-03-04', hours: [9, 15] });
  assert.equal(summarizeHistory([record('2026-01-01', 0, '003', 'A', 'a')]).branches.length, 1);
});

test('source coverage uses actual records, overrides stale accepted count and preserves metadata', () => {
  const sources = [{ signature: 'source-b', name: 'B.csv', rows: 20, accepted: 99, sheet: 'Datos' }, { signature: 'source-a', name: 'A.csv', rows: 3 }, { signature: 'empty', name: 'Empty.csv', rows: 0 }];
  const result = summarizeHistory(fixture(), sources);
  assert.deepEqual(result.sources[0], { ...sources[0], accepted: 2, first: '2025-12-31', last: '2026-01-02', days: 2, years: [2025, 2026], hours: [0, 9] });
  assert.deepEqual(result.sources[2], { ...sources[2], accepted: 0, first: null, last: null, days: 0, years: [], hours: [] });
  assert.deepEqual(summarizeHistory(fixture()).sources, []);
});

test('zero and negative measures are present, not missing, and periods distinguish years', () => {
  const result = summarizeHistory([record('2025-01-01', 0, '001', 'A', 'a', 0, 0), record('2026-01-01', 23, '001', 'A', 'a', -2, -30)]);
  assert.equal(result.summary.monthsCount, 2);
  assert.equal(result.summary.missingKgRows, 0);
  assert.equal(result.summary.missingAmountRows, 0);
});

test('empty history has empty observed series and null range', () => {
  assert.deepEqual(summarizeHistory([]), {
    summary: { rows: 0, first: null, last: null, yearsCount: 0, monthsCount: 0, daysCount: 0, hoursCount: 0, missingHourRows: 0, missingKgRows: 0, missingAmountRows: 0, productsCount: 0, branchesCount: 0 },
    years: [], months: [], hours: [], branches: [], sources: [],
  });
});

test('coverage calculation does not mutate records or source metadata', () => {
  const records = Object.freeze(fixture().map(Object.freeze)), source = Object.freeze({ signature: 'source-a', name: 'A.csv', rows: 3, accepted: 100 });
  const result = summarizeHistory(records, Object.freeze([source]));
  assert.equal(result.sources[0].accepted, 3);
  assert.equal(source.accepted, 100);
  assert.notEqual(result.sources[0], source);
});
