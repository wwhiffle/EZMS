'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const engine=require('../../engine/index');

const boardStub=(w,h,openCount,flags=0)=>({
  w,h,opening:Array.from({length:openCount},(_,i)=>i),initialFlags:Array.from({length:flags},(_,i)=>i)
});

test('wallMetrics 不因无关暗格数虚增分值，且惩罚预置旗与大片坍塌',()=>{
  const {wallMetrics,compareWallMetrics}=engine;
  const fact={clues:7,sets:5,total:false,layer:1};
  const mv1={kind:'resolution',depth:8,nodes:36,safe:[10],mines:[]};
  const mSmallCover=wallMetrics(boardStub(8,8,35),fact,mv1);
  const mBigCover=wallMetrics(boardStub(8,8,29),fact,mv1);
  assert.equal(mSmallCover.score,mBigCover.score,'覆盖格增加不得虚增城墙分');
  assert.equal(mSmallCover.depth,8);
  assert.equal(mSmallCover.proofKind,'resolution');

  const mvCollapse={kind:'resolution',depth:8,nodes:36,safe:[10,11,12,13,14,15,16,17],mines:[]};
  const mCollapse=wallMetrics(boardStub(8,8,35),fact,mvCollapse);
  assert.ok(compareWallMetrics(mSmallCover,mCollapse)>0,'聚焦单目标应胜过大片同时坍塌');

  const mFlagged=wallMetrics(boardStub(8,8,35,3),fact,mv1);
  assert.ok(compareWallMetrics(mSmallCover,mFlagged)>0,'无预置旗应胜过带预置旗的同构步骤');
});

test('wallMetrics 正确区分推导深度与高阶技巧复杂度（cut/enumeration/slack/weight）',()=>{
  const {wallMetrics,compareWallMetrics}=engine;
  const b=boardStub(8,8,30);
  const fact={clues:5,sets:2,total:false,layer:2};
  const eq=(s,k)=>({kind:'equation',row:{source:s},k});
  const sum=(a,b)=>({kind:'sum',a,b});

  const shallowLinear=wallMetrics(b,fact,{kind:'linear',slack:0,safe:[1],mines:[],inequality:sum(eq(1,1),eq(2,-1))});
  const deepWeighted=wallMetrics(b,fact,{kind:'linear',slack:1,safe:[1],mines:[],
    inequality:sum(sum(eq(1,2),eq(2,-1)),sum(eq(3,3),eq(4,-2)))});
  const cutProof=wallMetrics(b,fact,{kind:'cut',slack:0,safe:[1],mines:[],
    inequality:sum({kind:'floor',a:sum(eq(1,1),eq(2,1))},eq(3,-1))});
  const enumProof=wallMetrics(b,fact,{kind:'enumeration',depth:2,safe:[1],mines:[]});

  assert.ok(deepWeighted.depth>shallowLinear.depth);
  assert.equal(deepWeighted.maxWeight,3);
  assert.equal(cutProof.floorCount,1);
  assert.ok(compareWallMetrics(deepWeighted,shallowLinear)>0,'更深且带系数/松弛的推导分值更高');
  assert.ok(compareWallMetrics(cutProof,shallowLinear)>0,'含取整割的推导分值更高');
  assert.ok(compareWallMetrics(enumProof,shallowLinear)>0,'穷举分支推导分值高于同线索直出线性');
});

test('城墙模式三种推理方法与总雷数筛选均可生成并严格通过验证',()=>{
  const {generateWall,verify}=engine;
  for(const [wallLayer,w,h,requireTotal,minClues] of [[0,8,8,false,4],[1,8,8,false,4],[2,7,7,true,5]]) {
    const gen=generateWall({w,h,wallLayer,wallMinClues:minClues,wallRequireTotal:requireTotal},2027+wallLayer);
    let best=null;
    for(let i=0;i<60;i++) {
      const next=gen.next();
      if(next.done) break;
      if(next.value?.board) best=next.value;
      if(best && i>=20) break;
    }
    assert.ok(best,`layer=${wallLayer} 应在 60 轮内产出城墙局面`);
    assert.equal(best.wallStep.layer,wallLayer);
    assert.ok(best.wallMetrics.clues>=minClues);
    assert.ok(best.wallMetrics.depth>=1);
    if(requireTotal) assert.equal(best.wallMetrics.usesTotal,true);

    const b=best.board, flags=new Set(b.initialFlags??[]);
    const q={w:b.w,h:b.h,mines:b.mines,...(b.hidden?.size?{hidden:b.hidden}:{})};
    const rep=verify(b,q,{certify:true,trace:true,marks:flags,flags});
    assert.equal(rep.status,'passed');
    assert.equal(rep.openingMinimum,true);
    assert.equal(rep.stepFacts[0].layer,wallLayer);
  }
});
