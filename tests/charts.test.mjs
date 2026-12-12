import test from 'node:test';
import assert from 'node:assert/strict';
import {productPareto} from '../src/charts.mjs';
import {analyze} from '../src/engine.mjs';

test('ordena por la medida y usa todos los productos positivos en el acumulado',()=>{
  const products=[
    {code:'A',kg:30,amount:70},{code:'B',kg:50,amount:15},{code:'C',kg:20,amount:15},
    {code:'D',kg:0,amount:-15},{code:'E',kg:null,amount:null},
  ];
  const kilos=productPareto(products,'kg');
  assert.deepEqual(kilos.entries.map(item=>item.code),['B','A','C']);
  assert.equal(kilos.total,100);
  assert.equal(kilos.cutoff.rank,2);
  assert.equal(kilos.cutoff.cumulative,.8);
  assert.equal(kilos.excluded,2);
  assert.deepEqual(productPareto(products,'amount').entries.map(item=>item.code),['A','B','C']);
});

test('el corte puede quedar fuera de la primera página o faltar si no hay ventas positivas',()=>{
  const products=Array.from({length:40},(_,index)=>({code:'P'+String(index).padStart(2,'0'),kg:1}));
  const report=productPareto(products,'kg');
  assert.equal(report.entries[14].cumulative,.375);
  assert.equal(report.cutoff.rank,32);
  assert.equal(report.entries.at(-1).cumulative,1);
  assert.equal(productPareto([{code:'A',kg:-10}],'kg').cutoff,null);
});

test('las fechas y la sucursal modifican los productos que entran al Pareto',()=>{
  const records=[
    {date:'2026-12-01',branch:'001',code:'A',product:'Producto A',kg:25,amount:100},
    {date:'2026-12-02',branch:'001',code:'B',product:'Producto B',kg:8,amount:40},
    {date:'2026-12-01',branch:'003',code:'C',product:'Producto C',kg:100,amount:200},
  ];
  const make=(branch,day)=>productPareto(analyze(records,[],{branch,start:day,end:day}).products,'kg');
  assert.equal(make('001','2026-12-01').cutoff.code,'A');
  assert.equal(make('001','2026-12-02').cutoff.code,'B');
  assert.equal(make('003','2026-12-01').cutoff.code,'C');
});
