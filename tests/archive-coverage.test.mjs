import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoverageAccumulator, summarizeArchiveSources } from '../src/archive-coverage.mjs';
import { summarizeHistory } from '../src/history.mjs';

const record = (date,hour,branch,code,sourceId,kg=1,amount=10) => ({ date,hour,branch,code,product:`Producto ${code}`,sourceId,kg,amount,ticket:null });
const fixture = () => [
  record('2026-03-04',15,'001','A','source-a'),
  record('2025-12-31',0,'002','B','source-b'),
  record('2026-01-02',null,'003','C','source-a',null,30),
  record('2026-03-04',15,'003','A','source-a',4,null),
  record('2026-01-02',9,'001','A','source-b'),
  record('2026-01-02',9,'001','A','source-b',0,0),
  record('2026-01-02',23,'001','A','source-b',-2,-20),
];
function sourcesFor(records) {
  return ['source-a','source-b'].map(signature => ({ signature,name:`${signature}.csv`,rows:20,importedAt:'2026-12-05T12:00:00Z',coverage:createCoverageAccumulator().add(records.filter(row => row.sourceId === signature)).snapshot() }));
}

test('compact source coverage matches history from every original record', () => {
  const rows=fixture(), sources=sourcesFor(rows);
  assert.deepEqual(summarizeArchiveSources(sources),summarizeHistory(rows,sources));
});

test('year and branch filters preserve exact unique dates and source attribution', () => {
  const rows=fixture(), sources=sourcesFor(rows);
  for(const filters of [{year:2025},{year:'2026',branch:'001'},{branch:'003'},{year:2030},{branch:'desconocida'}]) {
    const selected=rows.filter(row => (filters.year == null || String(filters.year) === row.date.slice(0,4)) && (filters.branch == null || filters.branch === row.branch));
    assert.deepEqual(summarizeArchiveSources(sources,filters),summarizeHistory(selected,sources));
  }
});

test('batch accumulation does not store individual rows and snapshots do not alias internal state', () => {
  const rows=fixture(), accumulator=createCoverageAccumulator();
  accumulator.add(rows.slice(0,2)); accumulator.add(rows.slice(2));
  const first=accumulator.snapshot();
  assert.equal(first.days.length,5);
  assert(first.days.every(day => day.hours.length===24));
  assert(!('records' in first));
  first.days[0].hours[0]=999;
  assert.notEqual(accumulator.snapshot().days[0].hours[0],999);
  assert.deepEqual(accumulator.snapshot(),createCoverageAccumulator().add(rows).snapshot());
});

test('midnight remains observed and missing hours never become midnight', () => {
  const rows=[record('2026-01-01',0,'001','A','s',0,0),record('2026-01-01',null,'001','A','s',null,null)];
  const coverage=createCoverageAccumulator().add(rows).snapshot();
  assert.equal(coverage.days[0].hours[0],1);
  assert.equal(coverage.days[0].missingHourRows,1);
  const result=summarizeArchiveSources([{signature:'s',coverage}]);
  assert.equal(result.summary.missingKgRows,1);
  assert.equal(result.summary.missingAmountRows,1);
  assert.deepEqual(result.hours,[{hour:0,rows:1,days:1}]);
});

test('same product on multiple branches and years is counted once globally', () => {
  const rows=[record('2025-01-01',8,'001','A','s'),record('2026-01-01',8,'002','A','s'),record('2026-01-01',8,'003','B','s')];
  const coverage=createCoverageAccumulator().add(rows).snapshot();
  assert.equal(coverage.products.length,3);
  assert.equal(summarizeArchiveSources([{coverage}]).summary.productsCount,2);
  assert.equal(summarizeArchiveSources([{coverage}],{year:2026,branch:'002'}).summary.productsCount,1);
});

test('empty sources have null observed range and zero counts without fabricated periods', () => {
  assert.deepEqual(summarizeArchiveSources([]),summarizeHistory([]));
  const source={signature:'empty',name:'vacío.csv',coverage:createCoverageAccumulator().snapshot()};
  assert.deepEqual(summarizeArchiveSources([source]),summarizeHistory([],[source]));
});

test('coverage rejects malformed counters and dates rather than reporting invented completeness', () => {
  assert.throws(()=>createCoverageAccumulator().add([{date:'2026-02-30',branch:'001'}]),TypeError);
  const source=sourcesFor(fixture())[0];
  const malformed=structuredClone(source);malformed.coverage.days[0].hours[0]=10;
  assert.throws(()=>summarizeArchiveSources([malformed]),TypeError);
  assert.throws(()=>summarizeArchiveSources([{coverage:{days:[],products:null}}]),TypeError);
});

test('many rows on the same branch-day retain only compact counters and unique products', () => {
  const accumulator=createCoverageAccumulator();
  for(let batch=0;batch<100;batch++) accumulator.add(Array.from({length:1000},(_,index)=>record('2026-01-01',index%24,'001',`P${index%10}`,'s')));
  const coverage=accumulator.snapshot();
  assert.equal(coverage.days.length,1);
  assert.equal(coverage.days[0].rows,100000);
  assert.equal(coverage.products.length,10);
  assert.equal(summarizeArchiveSources([{coverage}]).summary.rows,100000);
});
