import test from "node:test";
import assert from "node:assert/strict";
import { appendSiltPrism, classifiedRasterCells, decodeSiltClassAlpha, isCurrentSiltRun, revealProgress } from "../src/eye/scene/siltModelGeometry.js";

test("Mithi clip alpha encodes Low through Very High as 200, 210, 220, 230",()=>{
  assert.deepEqual([200,210,220,230].map(decodeSiltClassAlpha),[0,1,2,3]);
  assert.equal(decodeSiltClassAlpha(190),-1);
  assert.equal(decodeSiltClassAlpha(220.5),-1);
});

test("one isolated classified raster cell emits a closed non-empty prism",()=>{
  const data=new Uint8ClampedArray(2*2*4);data[(1*2+1)*4+3]=230;
  const cells=classifiedRasterCells(data,2,2);
  assert.deepEqual(cells,[{x:1,y:1,classIndex:3}]);
  const geometry={positions:[],colors:[],indices:[],lifts:[]};
  appendSiltPrism(geometry,[{x:0,z:0},{x:1,z:0},{x:1,z:1},{x:0,z:1}],[2,2,2,2],1,[1,0,0]);
  assert.equal(geometry.positions.length/3,8);
  assert.equal(geometry.indices.length,36);
  assert.ok(geometry.positions.some((value,index)=>index%3===1&&value===1));
});

test("class reveal advances from zero to a completed state",()=>{
  assert.equal(revealProgress(0,1400),0);
  assert.ok(revealProgress(700,1400)>0&&revealProgress(700,1400)<1);
  assert.equal(revealProgress(1400,1400),1);
  assert.equal(revealProgress(1800,1400),1);
});

test("a changed date or area invalidates an older asynchronous analysis",()=>{
  assert.equal(isCurrentSiltRun(4,4,true),true);
  assert.equal(isCurrentSiltRun(4,5,true),false);
  assert.equal(isCurrentSiltRun(5,5,false),false);
});
