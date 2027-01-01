'use strict';

// 自动保存与恢复当前未完成的游戏进度（网页刷新与离线安卓版退出重开均有效）。
function makeGameAutoSave({seeds,positionGame,storage,now=()=>Date.now(),timers=globalThis,key='ezms.autosave.v1',debounceMs=150}={}) {
  let pending, lastSaved=null;

  function getStore() {
    if(storage!==undefined) return storage;
    try { return globalThis.localStorage??null; } catch { return null; }
  }

  function clearTimer() {
    if(pending!==undefined) {
      timers.clearTimeout(pending);
      pending=undefined;
    }
  }

  function clear() {
    clearTimer();
    lastSaved=null;
    const store=getStore();
    if(!store) return false;
    try { store.removeItem(key); return true; } catch { return false; }
  }

  function sanitizeNotes(entries,visible,redSet) {
    if(!Array.isArray(entries)) return [];
    const out=[], seen=new Set();
    for(const item of entries) {
      if(!Array.isArray(item) || item.length!==2) continue;
      const [cell,mark]=item;
      if(!Number.isInteger(cell) || cell<0 || cell>=visible.length || seen.has(cell)) continue;
      if(visible[cell]>=0 || redSet.has(cell)) continue;
      if(!mark || typeof mark.symbol!=='string' || !Number.isInteger(mark.level) || mark.level<0 || mark.level>99) continue;
      seen.add(cell);
      out.push([cell,{symbol:mark.symbol,level:mark.level}]);
    }
    return out;
  }

  function sanitizeParams(raw) {
    if(!raw || typeof raw!=='object') return {};
    const p={};
    for(const k of ['level','wallMethod']) if(typeof raw[k]==='string') p[k]=raw[k];
    for(const k of ['wallLayer','wallMinClues','wallMinSets']) if(Number.isInteger(raw[k])) p[k]=raw[k];
    if(typeof raw.wallRequireTotal==='boolean') p.wallRequireTotal=raw.wallRequireTotal;
    return p;
  }

  function sanitizeWallStep(raw,size) {
    if(!raw || typeof raw!=='object' || !Array.isArray(raw.safe) || !Array.isArray(raw.mines)) return undefined;
    const inRange=v=>Number.isInteger(v) && v>=0 && v<size;
    const safe=raw.safe.filter(inRange), mines=raw.mines.filter(inRange);
    if(!safe.length && !mines.length) return undefined;
    return {...raw,safe,mines};
  }

  function serialize(game) {
    if(!game || game.preview || game.numbers || game.state!=='playing') return null;
    if(!game.board?.bombs?.length || !game.original?.bombs?.length) return null;
    const seed=seeds.encode(game);
    const originalSeed=seeds.encode({
      board:game.original,
      visible:game.originalVisible,
      flags:game.originalFlags??[],
      notes:[]
    });
    const ts=now();
    const elapsedMs=game.started==null ? 0 : Math.max(0,Math.floor((game.ended??ts)-game.started));
    const p=sanitizeParams(game.p);
    const record={
      v:1,
      seed,
      originalSeed,
      blue:[...(game.notes?.layers?.blue??[])],
      archivedBlue:[...(game.notes?.layers?.archivedBlue??[])],
      proven:[...(game.proven??[])].filter(v=>Number.isInteger(v) && v>=0 && v<game.visible.length && game.flags.has(v)),
      elapsedMs,
      focus:Number.isInteger(game.focus)?game.focus:0,
      fixedLayout:!!game.board.fixedLayout,
      batchAutoSolve:!!game.batchAutoSolve,
      p,
      savedAt:ts
    };
    if(game.wallStep) record.wallStep=game.wallStep;
    if(game.wallMetrics) record.wallMetrics=game.wallMetrics;
    return JSON.stringify(record);
  }

  function saveNow(game) {
    clearTimer();
    const store=getStore();
    if(!store) return false;
    if(!game || game.preview || game.numbers) return false;
    if(game.state==='won') return clear();
    if(game.state!=='playing') return false;
    let payload;
    try { payload=serialize(game); } catch { return false; }
    if(!payload || payload===lastSaved) return true;
    try {
      store.setItem(key,payload);
      lastSaved=payload;
      return true;
    } catch { return false; }
  }

  function scheduleSave(getGame) {
    clearTimer();
    pending=timers.setTimeout(()=>{
      pending=undefined;
      saveNow(getGame());
    },debounceMs);
  }

  function load() {
    const store=getStore();
    if(!store) return null;
    let raw;
    try { raw=store.getItem(key); } catch { return null; }
    if(!raw) return null;
    try {
      const data=JSON.parse(raw);
      if(!data || data.v!==1 || typeof data.seed!=='string' || typeof data.originalSeed!=='string') {
        clear(); return null;
      }
      const position=seeds.decode(data.seed);
      const original=seeds.decode(data.originalSeed);
      if(position.numbers || original.numbers) { clear(); return null; }
      const size=position.visible.length;
      if(original.visible.length!==size || position.board.w!==original.board.w || position.board.h!==original.board.h) {
        clear(); return null;
      }
      const redSet=new Set((position.notes[0]??[]).map(([cell])=>cell));
      position.notes[1]=sanitizeNotes(data.blue,position.visible,redSet);
      position.notes[2]=sanitizeNotes(data.archivedBlue,position.visible,redSet);
      if(data.fixedLayout) {
        position.board.fixedLayout=true;
        original.board.fixedLayout=true;
      }
      const params=sanitizeParams(data.p);
      const game=positionGame(position,params);
      if(game.state!=='playing') { clear(); return null; }
      game.original=original.board;
      game.originalVisible=original.visible;
      game.originalFlags=original.flags;
      const proven=(Array.isArray(data.proven)?data.proven:[]).filter(v=>Number.isInteger(v) && v>=0 && v<size && game.flags.has(v));
      game.proven=new Set(proven);
      game.batchAutoSolve=!!data.batchAutoSolve;
      if(Number.isInteger(data.focus) && data.focus>=0 && data.focus<size) game.focus=data.focus;
      const elapsedMs=Number.isFinite(data.elapsedMs) && data.elapsedMs>0 ? Math.floor(data.elapsedMs) : 0;
      game.started=elapsedMs>0 ? now()-elapsedMs : null;
      const wallStep=sanitizeWallStep(data.wallStep,size);
      if(wallStep) game.wallStep=wallStep;
      if(data.wallMetrics && typeof data.wallMetrics==='object') game.wallMetrics=data.wallMetrics;
      lastSaved=raw;
      return game;
    } catch {
      clear();
      return null;
    }
  }

  return {key,saveNow,scheduleSave,load,clear,cancel:clearTimer};
}

if(typeof module!=='undefined') module.exports=makeGameAutoSave;
