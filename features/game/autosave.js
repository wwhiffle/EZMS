'use strict';

// 自动保存与手动存档（网页 localStorage 与安卓离线原生存储同步写入）。
function makeGameAutoSave({seeds,positionGame,storage,now=()=>Date.now(),timers=globalThis,key='ezms.autosave.v1',manualKey='ezms.manualsave.v1',debounceMs=40}={}) {
  let pending, lastSaved=null;

  function stores() {
    if(storage!==undefined) return storage?[storage]:[];
    const list=[];
    try { if(globalThis.ezmsNativeStore) list.push(globalThis.ezmsNativeStore); } catch {}
    try { if(globalThis.localStorage) list.push(globalThis.localStorage); } catch {}
    return list;
  }

  function readSlot(slot) {
    for(const store of stores()) {
      try {
        const value=store.getItem(slot);
        if(value) return value;
      } catch {}
    }
    return null;
  }

  function writeSlot(slot,value) {
    let ok=false;
    for(const store of stores()) {
      try { store.setItem(slot,value); ok=true; } catch {}
    }
    return ok;
  }

  function removeSlot(slot) {
    let ok=false;
    for(const store of stores()) {
      try { store.removeItem(slot); ok=true; } catch {}
    }
    return ok;
  }

  function clearTimer() {
    if(pending!==undefined) {
      timers.clearTimeout(pending);
      pending=undefined;
    }
  }

  function clear(slot=key) {
    if(slot===key) { clearTimer(); lastSaved=null; }
    return removeSlot(slot);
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

  function saveTo(slot,game) {
    if(!stores().length) return false;
    if(!game || game.preview || game.numbers) return false;
    if(game.state==='won') return slot===key ? clear(key) : false;
    if(game.state!=='playing') return false;
    let payload;
    try { payload=serialize(game); } catch { return false; }
    if(!payload) return false;
    if(slot===key && payload===lastSaved) return true;
    if(!writeSlot(slot,payload)) return false;
    if(slot===key) lastSaved=payload;
    return true;
  }

  function saveNow(game) {
    clearTimer();
    return saveTo(key,game);
  }

  function saveManual(game) {
    const ok=saveTo(manualKey,game);
    if(ok) saveNow(game);
    return ok;
  }

  function scheduleSave(getGame) {
    clearTimer();
    pending=timers.setTimeout(()=>{
      pending=undefined;
      saveNow(getGame());
    },debounceMs);
  }

  function loadSlot(slot) {
    const raw=readSlot(slot);
    if(!raw) return null;
    try {
      const data=JSON.parse(raw);
      if(!data || data.v!==1 || typeof data.seed!=='string' || typeof data.originalSeed!=='string') {
        clear(slot); return null;
      }
      const position=seeds.decode(data.seed);
      const original=seeds.decode(data.originalSeed);
      if(position.numbers || original.numbers) { clear(slot); return null; }
      const size=position.visible.length;
      if(original.visible.length!==size || position.board.w!==original.board.w || position.board.h!==original.board.h) {
        clear(slot); return null;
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
      if(game.state!=='playing') { clear(slot); return null; }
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
      if(slot===key) lastSaved=raw;
      return game;
    } catch {
      clear(slot);
      return null;
    }
  }

  return {
    key,
    manualKey,
    saveNow,
    saveManual,
    scheduleSave,
    load:()=>loadSlot(key),
    loadManual:()=>loadSlot(manualKey),
    hasManual:()=>!!readSlot(manualKey),
    clear:()=>clear(key),
    clearManual:()=>clear(manualKey),
    cancel:clearTimer
  };
}

if(typeof module!=='undefined') module.exports=makeGameAutoSave;
