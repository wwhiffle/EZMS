const test=require('node:test');
const assert=require('node:assert/strict');
const engine=require('../engine/index.js');
const makePositionSeeds=require('../features/seed/codec.js');
const {makeMarkHistory,makeManualBatch,restoreManualMarks}=require('../features/marking/model.js');
const makeRegionSelection=require('../features/selection/model.js');
const makeSelectionExpression=require('../features/selection/expression.js');
const makeGameModel=require('../board/position-model.js');
const makeGameAutoSave=require('../features/game/autosave.js');

function memoryStorage() {
  const map=new Map();
  return {
    getItem:k=>map.has(k)?map.get(k):null,
    setItem:(k,v)=>map.set(k,String(v)),
    removeItem:k=>map.delete(k),
    size:()=>map.size
  };
}

function setup() {
  const seeds=makePositionSeeds(engine.adj);
  const regionSelection=makeRegionSelection(engine.adj,makeSelectionExpression());
  const gameModel=makeGameModel({engine,seeds,makeMarkHistory,makeSelectionHistory:regionSelection.history});
  const storage=memoryStorage();
  let clock=100000;
  const timers={
    id:1,
    map:new Map(),
    setTimeout(fn){const id=this.id++;this.map.set(id,fn);return id;},
    clearTimeout(id){this.map.delete(id);},
    flush(){const fns=[...this.map.values()];this.map.clear();for(const fn of fns) fn();}
  };
  const autoSave=makeGameAutoSave({seeds,positionGame:gameModel.positionGame,storage,now:()=>clock,timers});
  return {seeds,gameModel,storage,timers,autoSave,setClock:v=>{clock=v;}};
}

test('自动保存与恢复完整保留开局快照、当前进度、旗标、红蓝绿笔记与计时',()=>{
  const {seeds,gameModel,storage,autoSave,setClock}=setup();
  // 6x6 棋盘：第 0 格为雷，其余安全；初始只打开角上 20 格之外的部分安全格，模拟玩到一半
  const cells=Array(36).fill('0');
  cells[5]='1'; // 雷
  cells[11]='1'; // 雷
  const initial=seeds.create(6,6,cells.join(''));
  initial.visible=initial.board.clues.map((_,i)=>i===0 || i===1 ? initial.board.clues[i] : -1);
  initial.board.opening=[0,1];
  const game=gameModel.positionGame(initial,{level:'normal'});
  game.started=85000; // 已用时 15 秒
  // 模拟游戏中又打开了几格并插旗（实际对局中 advance() 返回新数组，不修改 originalVisible）
  game.visible=game.visible.slice();
  game.visible[6]=game.board.clues[6];
  game.visible[7]=game.board.clues[7];
  game.opened=4;
  game.flags.add(5);
  game.proven.add(5);
  game.focus=12;
  // 蓝标与绿标笔记
  game.notes.layers.blue.set(14,{symbol:'x',level:1});
  game.notes.layers.archivedBlue.set(15,{symbol:'/',level:0});
  // 未提交红标（来自 manual.marked）
  const state=Array(36).fill('either');
  state[11]='mine';
  state[12]='safe';
  game.manual=makeManualBatch(state,game.flags,s=>new Map([[11,'mine'],[12,'safe']]),game.notes);
  game.manual.record([11],'mine');

  assert.equal(autoSave.saveNow(game),true);
  // 模拟退出应用 2 小时后重新打开
  setClock(100000+7200000);
  const restored=autoSave.load();
  assert.ok(restored);
  assert.equal(restored.state,'playing');
  assert.equal(restored.opened,4);
  assert.deepEqual([...restored.flags],[5]);
  assert.deepEqual([...restored.proven],[5]);
  assert.equal(restored.focus,12);
  assert.equal(restored.p.level,'normal');
  // 用时仍延续退出前的 15 秒，不计入离线时间
  assert.equal((100000+7200000)-restored.started,15000);
  // 原始开局快照保持为最开始的 [0,1]，用于「重开本局」
  assert.deepEqual(restored.originalVisible.flatMap((v,i)=>v>=0?[i]:[]),[0,1]);
  assert.deepEqual([...restored.originalFlags],[]);
  // 红蓝绿三层标记全部保留
  assert.deepEqual(restored.notes.layers.red.get(11),{symbol:'x',level:0});
  assert.deepEqual(restored.notes.layers.blue.get(14),{symbol:'x',level:1});
  assert.deepEqual(restored.notes.layers.archivedBlue.get(15),{symbol:'/',level:0});
  // 通过 restoreManualMarks 恢复本轮确认进度
  const batch=restoreManualMarks(state,restored.flags,s=>new Map([[11,'mine'],[12,'safe']]),restored.notes);
  assert.equal(batch.marked.size,1);
  assert.equal(batch.marked.get(11),'mine');
  assert.equal(restored.notes.layers.red.size,0);
  assert.equal(storage.size(),1);
});

test('城墙模式保留 wallStep/wallMetrics/fixedLayout；通关或损坏数据时自动清理存档',()=>{
  const {seeds,gameModel,storage,autoSave,timers}=setup();
  const cells=Array(49).fill('0');
  cells[6]='1'; cells[13]='1';
  const init=seeds.create(7,7,cells.join(''));
  init.visible[0]=init.board.clues[0];
  init.board.opening=[0];
  init.board.fixedLayout=true;
  const g=gameModel.positionGame(init,{level:'wall',wallLayer:1,wallMethod:'1',wallRequireTotal:true,wallMinClues:5,wallMinSets:2});
  g.wallStep={safe:[1],mines:[6],layer:1};
  g.wallMetrics={clues:5,sets:2,score:180};

  autoSave.scheduleSave(()=>g);
  assert.equal(storage.size(),0);
  timers.flush();
  assert.equal(storage.size(),1);

  const loaded=autoSave.load();
  assert.equal(loaded.board.fixedLayout,true);
  assert.equal(loaded.original.fixedLayout,true);
  assert.deepEqual(loaded.wallStep,{safe:[1],mines:[6],layer:1});
  assert.deepEqual(loaded.wallMetrics,{clues:5,sets:2,score:180});
  assert.equal(loaded.p.wallLayer,1);
  assert.equal(loaded.p.wallRequireTotal,true);

  // 预览与纯数字草稿不会覆盖当前存档
  const savedBefore=storage.getItem(autoSave.key);
  assert.equal(autoSave.saveNow({...g,preview:true}),false);
  assert.equal(autoSave.saveNow({...g,numbers:true}),false);
  assert.equal(storage.getItem(autoSave.key),savedBefore);

  // 通关后自动清除存档
  gameModel.markWon(g,123456);
  autoSave.saveNow(g);
  assert.equal(storage.size(),0);

  // 损坏的数据自动清除且不抛异常
  storage.setItem(autoSave.key,'{broken-json');
  assert.equal(autoSave.load(),null);
  assert.equal(storage.size(),0);
});

test('原生存储桥与 localStorage 双写回退、手动存档与自动存档相互独立',()=>{
  const seeds=makePositionSeeds(engine.adj);
  const regionSelection=makeRegionSelection(engine.adj,makeSelectionExpression());
  const gameModel=makeGameModel({engine,seeds,makeMarkHistory,makeSelectionHistory:regionSelection.history});
  const nativeStore=memoryStorage();
  const localStore=memoryStorage();
  const prevNative=globalThis.ezmsNativeStore;
  const prevLocal=globalThis.localStorage;
  globalThis.ezmsNativeStore=nativeStore;
  globalThis.localStorage=localStore;
  try {
    let clock=500000;
    const autoSave=makeGameAutoSave({seeds,positionGame:gameModel.positionGame,now:()=>clock});
    const cells=Array(36).fill('0');
    cells[5]='1';
    const init=seeds.create(6,6,cells.join(''));
    init.visible[0]=init.board.clues[0];
    init.board.opening=[0];
    const game=gameModel.positionGame(init,{level:'normal'});
    game.started=clock-8000;

    // 手动存档同时写入原生存储与 localStorage，并独立于后续进展和通关清理
    assert.equal(autoSave.hasManual(),false);
    assert.equal(autoSave.saveManual(game),true);
    assert.equal(autoSave.hasManual(),true);
    assert.ok(nativeStore.getItem(autoSave.manualKey));
    assert.ok(localStore.getItem(autoSave.manualKey));

    // 游戏继续推进后自动存档更新，但手动存档仍停留在保存时刻
    game.visible=game.visible.slice();
    game.visible[6]=game.board.clues[6];
    game.opened=2;
    game.flags.add(5);
    assert.equal(autoSave.saveNow(game),true);

    // 通关后自动存档清除，但手动存档保留，可供随时读档重玩
    gameModel.markWon(game,clock+2000);
    autoSave.clear();
    assert.equal(autoSave.load(),null);
    assert.equal(autoSave.hasManual(),true);

    // 即使只剩 localStorage（例如原生槽为空），也能回退读取
    nativeStore.removeItem(autoSave.manualKey);
    const loaded=autoSave.loadManual();
    assert.ok(loaded);
    assert.equal(loaded.opened,1);
    assert.equal(loaded.flags.size,0);

    // 手动存档损坏时自动清理
    nativeStore.setItem(autoSave.manualKey,'bad');
    localStore.setItem(autoSave.manualKey,'bad');
    assert.equal(autoSave.loadManual(),null);
    assert.equal(autoSave.hasManual(),false);
  } finally {
    if(prevNative===undefined) delete globalThis.ezmsNativeStore; else globalThis.ezmsNativeStore=prevNative;
    if(prevLocal===undefined) delete globalThis.localStorage; else globalThis.localStorage=prevLocal;
  }
});
