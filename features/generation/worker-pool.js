'use strict';

// 并行搜索接收 Worker 适配器和引擎策略，通过事件通知页面。
function makeGenerationController({rank,scheduleFor,logicalCores,randomSeed,openWorker,workerCode=generationWorkerCode,
  compareWall,onChange,onStart,onProgress,onCandidate,onFailure,onResult}) {
  let activeSearch;

  function stop() {
    for(const lane of activeSearch?.active??[]) lane.terminate();
    activeSearch=null;
    onChange();
  }

  function progressOf(task) {
    let tried=0,passed=0;
    for(const lane of task.lanes.values()) {tried+=lane.tried;passed+=lane.passed;}
    return {tried,passed,target:task.target};
  }

  function accept() {
    const task=activeSearch;
    if(!task?.best) return false;
    const {best,p}=task;
    const {tried,passed}=progressOf(task);
    stop();
    onResult(best,p,tried,passed);
    return true;
  }

  function start(p) {
    const {target}=rank(p);
    const schedule=scheduleFor(p,logicalCores());
    let canStartMore=true, originalLane, replacedOriginal=false;
    const task=activeSearch={lanes:new Map(),active:new Set(),p,target,continuous:!!schedule.continuous,best:null};
    const progress=()=>progressOf(task);
    function failed(lane,kind,detail) {
      if(activeSearch!==task || !task.active.delete(lane)) return;
      lane.terminate();
      if(lane===originalLane) {
        if(!replacedOriginal) {
          try { startLane(true); replacedOriginal=true; return; }
          catch { /* 已运行的辅助线程仍可完成搜索。 */ }
        }
      }
      if(task.active.size) return;
      if(task.continuous && task.best) {accept();return;}
      stop(true);
      onFailure(kind,detail);
    }
    function startLane(originalTarget) {
      const seed=randomSeed();
      const lane=openWorker(workerCode);
      lane.onmessage=({data})=>{
        if(activeSearch!==task || !task.active.has(lane)) return;
        if(data.error) {failed(lane,'search',data.error);return;}
        if(data.candidate) {
          const c=data.candidate;
          task.lanes.set(lane,{tried:c.tried,passed:c.passed});
          const merged=progress();
          const better=!task.best || (compareWall ? compareWall(c.wallMetrics,task.best.wallMetrics)>0 : (c.wallMetrics?.score??0)>(task.best.wallMetrics?.score??-Infinity));
          if(better) {
            task.best=c;
            onCandidate?.(task.best,p,merged);
            onChange();
          } else {
            onProgress(merged,task.best);
          }
          startLanes(schedule.lanesAt(merged.tried));
          return;
        }
        if(data.question) {
          // 首个成功棋局（删问号后）即为结果，其余线程终止。
          if(!data.final || !data.question.board) return;
          const {tried,passed}=progress();
          stop();
          onResult(data.question,p,tried,passed);
          return;
        }
        if(data.progress) {
          task.lanes.set(lane,data.progress);
          const merged=progress();
          startLanes(schedule.lanesAt(merged.tried));
          onProgress(merged,task.best);
          return;
        }
        const result=data.result;
        task.lanes.set(lane,result);
        task.finalResult={lane,result};
        // 等待 Worker 完成最终问号准备；question(final) 到达后再终止并开局。
        return;
      };
      lane.onerror=()=>failed(lane,'worker');
      try { lane.postMessage({p,seed,originalTarget}); }
      catch(error) { lane.terminate(); throw error; }
      task.lanes.set(lane,{tried:0,passed:0});
      task.active.add(lane);
      if(originalTarget) originalLane=lane;
    }
    function startLanes(desired) {
      // 退役线程仍计入累计进度，补位只占原有的一个并发名额。
      const scheduled=task.lanes.size-Number(replacedOriginal);
      for(let count=scheduled;canStartMore && count<desired;count++) {
        try { startLane(!originalLane); }
        catch { canStartMore=false; }
      }
    }
    startLanes(schedule.initial);
    if(!task.active.size) {
      stop();
      onFailure('startup');
      return;
    }
    onChange();
    onStart(p);
  }

  return {start,stop,accept,
    get searching(){return !!activeSearch;},
    get continuous(){return !!activeSearch?.continuous;},
    get canAccept(){return !!activeSearch?.best;}
  };
}

if(typeof module!=='undefined') module.exports=options=>makeGenerationController({...options,workerCode:options.workerCode??require('./search-worker')});
