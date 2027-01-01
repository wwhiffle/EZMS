'use strict';

// 城墙模式（单步极难谜题）：面向全部允许尺寸（≥7×7，无 10×10 限制），
// 按玩家所选推理方法（或随机）与难度筛选条件（必须涉及总雷数、最少线索、最少多集合），
// 通过多核心拼接、邻接高密簇叠加与去问号扩建持续迭代强化，直到玩家点击「完成生成」。
function makeGenerationWall(deps) {
  const {
    adj,random,verify,opening,
    coreLibrary,catalog,candidates,
    denseOpeningSearch,nearbyClues,generate,
    wallMetrics,compareWallMetrics,matchesFilters,buildSealedBoard,
    wallShuffle,occupancyOf,stampJunction,stampWeightedCore,stampCluster,buildPlusOneCandidate
  }=deps;

  // 切至步骤 si 之前的状态并重新严格认证 step 0。
  function snapshotAtStep(srcBoard,rep,si,targetLayer,filters) {
    const {w,h}=srcBoard, area=w*h;
    const vis=opening(srcBoard), flags=new Set(srcBoard.initialFlags??[]);
    const hidden=new Set(srcBoard.hidden??[]);
    for(let i=0;i<si;i++) {
      const prev=rep.trace[i];
      for(const v of (prev.mines??(prev.value?prev.vs:[])??[])) flags.add(v);
      for(const v of (prev.safe??(prev.value?[]:prev.vs)??[])) {
        vis[v]=srcBoard.clues[v];
        if(!prev.commit) hidden.add(v);
      }
      if(prev.commit) for(const v of prev.commit.safe) hidden.delete(v);
    }
    const openingCells=[];
    for(let v=0;v<area;v++) if(vis[v]>=0) openingCells.push(v);
    if(!openingCells.length) return null;
    const snap={...srcBoard,opening:openingCells,hidden,fixedLayout:true,...(flags.size?{initialFlags:[...flags]}:{})};
    const q={w,h,mines:snap.mines,...(hidden.size?{hidden}:{})};
    const r2=verify(snap,q,{certify:true,trace:true,marks:flags,flags});
    if(r2.status!=='passed' || !r2.steps || !r2.openingMinimum) return null;
    const f0=r2.stepFacts[0], mv0=r2.trace[0];
    if(!f0 || !mv0 || f0.layer!==targetLayer) return null;
    if(!matchesFilters(f0,filters.minClues,filters.minSets,filters.requireTotal)) return null;
    const safe=(mv0.safe??(mv0.value?[]:mv0.vs)??[]).filter(v=>v>=0 && !flags.has(v));
    const mines=(mv0.mines??(mv0.value?mv0.vs:[])??[]).filter(v=>v>=0 && !flags.has(v));
    if(!safe.length && !mines.length) return null;
    const m=wallMetrics(snap,f0,mv0);
    const wallStep={safe,mines,layer:f0.layer,clues:f0.clues,sets:f0.sets,total:!!f0.total,depth:m.depth,sources:mv0.sources??[]};
    return {board:snap,report:{...r2,trace:[]},wallStep,wallMetrics:m};
  }

  function extractBestStep(srcBoard,targetLayer,filters,minScore=-Infinity,allowEscalate=false) {
    if(!srcBoard || !srcBoard.opening?.length) return null;
    const flags=new Set(srcBoard.initialFlags??[]);
    const q={w:srcBoard.w,h:srcBoard.h,mines:srcBoard.mines,...(srcBoard.hidden?.size?{hidden:srcBoard.hidden}:{})};
    let rep=verify(srcBoard,q,{certify:true,trace:true,marks:flags,flags});
    if(allowEscalate && rep.status==='minimum-unavailable') {
      rep=verify(srcBoard,q,{certify:true,trace:true,marks:flags,flags,escalate:true});
    }
    if(rep.status!=='passed' || !rep.steps) return null;
    const scored=[];
    for(let si=0;si<rep.stepFacts.length;si++) {
      const f=rep.stepFacts[si], mv=rep.trace[si];
      if(!f || !mv || f.layer!==targetLayer) continue;
      if(!matchesFilters(f,filters.minClues,filters.minSets,filters.requireTotal)) continue;
      const m=wallMetrics(srcBoard,f,mv);
      if(m.score<minScore-12) continue;
      scored.push({si,score:m.score,depth:m.depth,clues:f.clues,sets:f.sets,targets:m.targets});
    }
    scored.sort((a,b)=>(b.score-a.score)||(b.depth-a.depth)||(b.clues-a.clues)||(b.sets-a.sets)||(a.targets-b.targets));
    for(let j=0;j<Math.min(8,scored.length);j++) {
      const res=snapshotAtStep(srcBoard,rep,scored[j].si,targetLayer,filters);
      if(res) return res;
    }
    return null;
  }

  // 把参与当前推理的公开线索改为问号格，迫使求解器引入「总雷数」并联合更多远处线索。
  function tryHideClueForTotal(srcBoard,targetLayer,filters,minScore,localR,sources,maxTries=3) {
    if(!srcBoard?.opening?.length) return null;
    const openSet=new Set(srcBoard.opening), hidden=srcBoard.hidden??new Set();
    let pool=(sources??[]).filter(v=>v>=0 && openSet.has(v) && !hidden.has(v));
    if(!pool.length) pool=srcBoard.opening.filter(v=>!hidden.has(v) && srcBoard.ns[v].some(u=>!openSet.has(u)));
    if(!pool.length) return null;
    const order=wallShuffle(pool,localR), tries=Math.min(order.length,maxTries);
    for(let t=0;t<tries;t++) {
      const nextHidden=new Set(hidden);
      nextHidden.add(order[t]);
      if(localR(3)===0 && order.length>1) nextHidden.add(order[(t+1)%order.length]);
      const res=extractBestStep({...srcBoard,hidden:nextHidden},targetLayer,filters,minScore);
      if(res) return res;
    }
    return null;
  }

  // 主生成器：全尺寸启用多核心拼接、邻接高密簇叠加与去问号扩建。
  function* generateWall(p,seed) {
    const {w,h}=p, area=w*h, ns=adj(w,h), r=random(seed);
    if(w<7 || h<7) throw Error('城墙模式支持 7×7 及以上棋盘（确保三种推理方法均可生成最难配置）。');
    const available=[0,1,2];
    const targetLayer=available.includes(p.wallLayer) ? p.wallLayer : available[r(available.length)];
    const filters={
      minClues:Math.max(3,Number(p.wallMinClues)||3),
      minSets:Math.max(0,Number(p.wallMinSets)||0),
      requireTotal:!!p.wallRequireTotal
    };
    const weightedCount=coreLibrary?.count('weighted')??0;
    // 借助 coreLibrary.clues() 免解析扫描全部加权核心，精准锁定最高线索档（如 12 线索）与次高档（如 11 线索）。
    const eliteWeightedIdx=[], topWeightedIdx=[];
    if(weightedCount>0 && (targetLayer===1 || (targetLayer===2 && w>=10 && h>=10))) {
      let maxClues=0;
      const clueOf=coreLibrary.clues ? i=>coreLibrary.clues('weighted',i) : null;
      if(clueOf) {
        for(let i=0;i<weightedCount;i++) {
          const c=clueOf(i);
          if(c>maxClues) maxClues=c;
        }
        const topCut=Math.max(8,maxClues-1);
        for(let i=0;i<weightedCount;i++) {
          const c=clueOf(i);
          if(c===maxClues && maxClues>=8) eliteWeightedIdx.push(i);
          else if(c>=topCut) topWeightedIdx.push(i);
        }
      } else {
        const sampleCap=Math.min(weightedCount,2400);
        const stride=weightedCount<=sampleCap?1:weightedCount/sampleCap;
        const sampled=[];
        for(let s=0;s<sampleCap;s++) {
          const idx=Math.floor(s*stride);
          const t=coreLibrary.template('weighted',idx);
          if(!t) continue;
          let clues=0;
          for(let j=0;j<t.length;j++) if(t[j][2]==='0') clues++;
          if(clues>maxClues) maxClues=clues;
          if(clues>=8) sampled.push([idx,clues]);
        }
        const topCut=Math.max(8,maxClues-1);
        for(const [idx,clues] of sampled) {
          if(clues===maxClues && maxClues>=8) eliteWeightedIdx.push(idx);
          else if(clues>=topCut) topWeightedIdx.push(idx);
        }
      }
    }

    // 整数模块按 k=4 → k=5 → k=6 → k=7 → k=3 排序并惰性缓存 catalog。
    const orderRank=k=>k===4?0:k===5?1:k===6?2:k===7?3:4;
    const rawIntModules=wallShuffle(candidates(2),r).sort((a,b)=>orderRank(a.k)-orderRank(b.k));
    const intCache=new Map();
    function getIntEntry(idx) {
      if(!intCache.has(idx)) {
        const m=rawIntModules[idx], cat=catalog(m);
        const vals=wallShuffle(cat.sealed.filter(s=>s.layer===2),r);
        intCache.set(idx,{m,cat,vals});
      }
      return intCache.get(idx);
    }

    const hardIntIdx=[];
    for(let i=0;i<rawIntModules.length;i++) if(rawIntModules[i].k>=5) hardIntIdx.push(i);
    let scanQueue=null, scanPos=0;
    function nextIntPair(preferHard=false) {
      if(!rawIntModules.length) return null;
      if(!scanQueue) {
        scanQueue=[];
        for(let i=0;i<rawIntModules.length;i++) {
          if(rawIntModules[i].k!==4) continue;
          const entry=getIntEntry(i);
          for(let vi=0;vi<entry.vals.length;vi++) scanQueue.push([i,vi,false]);
        }
      }
      if(!preferHard && scanPos<scanQueue.length) {
        const [i,vi,shuffleBombs]=scanQueue[scanPos++];
        const entry=getIntEntry(i);
        return {cat:entry.cat,val:entry.vals[vi],shuffleBombs};
      }
      const useHard=hardIntIdx.length && (preferHard || r(4)!==0);
      const i=useHard ? hardIntIdx[r(hardIntIdx.length)] : r(rawIntModules.length);
      const entry=getIntEntry(i);
      if(!entry.vals.length) return null;
      return {cat:entry.cat,val:entry.vals[r(entry.vals.length)],shuffleBombs:r(2)===0};
    }

    const near=nearbyClues(ns);
    const layoutKey=b=>b.opening.slice().sort((a,c)=>a-c)+':'+b.bombs.map(Number).join('')+':'+[...(b.hidden??[])].sort((a,c)=>a-c).join(',')+':'+(b.initialFlags??[]).join(',');
    const seen=new Set();
    let best=null, passed=0, constructed=0, stagnant=0;
    // 精英池：保留不同线索数/多集合数/总雷数特征的强者，避免卡在单一局部最优上。
    const elite=[];
    const maxElite=8;
    function updateElite(entry) {
      if(!entry?.board || !entry?.wallMetrics || !entry?.wallStep) return;
      const m=entry.wallMetrics;
      const floor=(best?.wallMetrics?.score??0)-48;
      if(elite.length>=maxElite && m.score<floor && m.clues<(best?.wallMetrics?.clues??0) && m.sets<(best?.wallMetrics?.sets??0)) return;
      const tag=`${m.clues}:${m.sets}:${Number(m.usesTotal)}`;
      const dup=elite.findIndex(e=>`${e.wallMetrics.clues}:${e.wallMetrics.sets}:${Number(e.wallMetrics.usesTotal)}`===tag);
      if(dup>=0) {
        if(compareWallMetrics(m,elite[dup].wallMetrics)>0) elite[dup]=entry;
        return;
      }
      elite.push(entry);
      if(elite.length>maxElite) {
        elite.sort((a,b)=>compareWallMetrics(b.wallMetrics,a.wallMetrics));
        // 保护当前线索最多与多集合最多的种子不被分数淘汰。
        const keep=new Set([0]);
        let maxC=0, maxS=0;
        for(let i=1;i<elite.length;i++) {
          if(elite[i].wallMetrics.clues>elite[maxC].wallMetrics.clues) maxC=i;
          if(elite[i].wallMetrics.sets>elite[maxS].wallMetrics.sets) maxS=i;
        }
        keep.add(maxC); keep.add(maxS);
        for(let i=elite.length-1;i>=0 && elite.length>maxElite;i--) if(!keep.has(i)) elite.splice(i,1);
      }
    }

    function consider(result,k,route) {
      if(!result?.board || !result?.wallMetrics || !result?.wallStep) return null;
      const key=layoutKey(result.board);
      if(seen.has(key)) return null;
      if(seen.size>=4096) seen.delete(seen.values().next().value);
      seen.add(key);
      passed++;
      const entry={...result,tried:k,passed,constructed,route};
      updateElite(entry);
      if(!best || compareWallMetrics(result.wallMetrics,best.wallMetrics)>0) {
        best=entry;
        stagnant=0;
        return best;
      }
      return null;
    }

    let refGen, refLevel=targetLayer===2?'integer':targetLayer===1?'weighted':'dense', denseBox;
    function pullDenseOpening(id) {
      if(!denseOpeningSearch) return null;
      const maxPeak=Math.min(18,Math.max(8,Math.floor(Math.min(w,h)*1.3)));
      if(!denseBox) {
        const peak=best?Math.min(maxPeak,Math.max(8,(best.wallMetrics?.clues??6)+1+r(3))):Math.min(maxPeak,7+r(6));
        denseBox={next:denseOpeningSearch({w,h},ns,near,id^0xde45e,peak,peak,40,true),rounds:0};
      }
      denseBox.rounds++;
      for(const trial of denseBox.next()) if(trial?.board) {
        if(denseBox.rounds>=4) denseBox=undefined;
        return {...trial.board,fixedLayout:true};
      }
      if(denseBox.rounds>=4) denseBox=undefined;
      return null;
    }
    function pullRefBoard(id) {
      if(!generate) return null;
      if(!refGen) refGen=generate({w,h,level:refLevel},id^0x4a11);
      const burst=(targetLayer===2 || area>=100 || (targetLayer===0 && filters.requireTotal))?1:2;
      for(let step=0;step<burst;step++) {
        const next=refGen.next();
        if(next.done) {refGen=undefined;return null;}
        if(next.value?.board) {refGen=undefined;return next.value.board;}
        if(next.value?.tried>=10) {refGen=undefined;return null;}
      }
      return null;
    }

    // 在精英池局面上扩建：隐藏线索迫使引入总雷数、揭开问号增高多集合、变异前沿雷位、叠第二核心/密簇。
    function tryAmplifyFrom(base,id,localR,minScore,k) {
      if(!base) return null;
      const {board}=base;
      const srcList=(base.wallStep?.sources??[]).filter(v=>v>=0);
      const srcSet=new Set(srcList);
      const op=localR(100);
      // 仅在长时间停滞且已有高线索精英种子时启用昂贵的 escalate 重试，避免常规扩建被单次验证拖慢数秒。
      const allowEsc=area>=100 && stagnant>=6 && (base.wallMetrics?.clues??0)>=9;

      // Op A: 隐藏线索（可选同步在附近叠加耦合密簇搭桥）迫使引入总雷数。
      if(op<(base.wallMetrics?.usesTotal?16:32)) {
        if(targetLayer===1 && localR(2)===0 && srcList.length) {
          const {used,clueCells,covered,bombs,initialFlags}=occupancyOf(board);
          const nextHidden=new Set(board.hidden??[]);
          const cStar=srcList[localR(srcList.length)];
          if(clueCells.has(cStar)) {
            clueCells.delete(cStar);
            nextHidden.add(cStar);
            const anchorSet=new Set([cStar,...ns[cStar].filter(u=>covered.has(u)),...(base.wallStep?.safe??[]),...(base.wallStep?.mines??[])]);
            const clusterTarget=2+localR(Math.max(2,Math.min(10,Math.floor(area*0.09))));
            if(stampCluster(w,h,ns,localR,used,clueCells,covered,bombs,clusterTarget,true,anchorSet)) {
              const sealed=buildSealedBoard(w,h,ns,clueCells,covered,bombs,id,initialFlags);
              if(sealed) {
                const mergedHidden=new Set([...(sealed.hidden??[]),...nextHidden]);
                constructed++;
                const res=extractBestStep({...sealed,hidden:mergedHidden},targetLayer,filters,minScore,allowEsc);
                if(res) return res;
              }
            }
          }
        }
        constructed++;
        const hid=tryHideClueForTotal({...board,seed:id},targetLayer,filters,minScore,localR,srcList,3);
        if(hid) return hid;
      }

      // Op B: 揭开靠近活跃核心前沿的问号格，直接推高多集合数。
      if(board.hidden?.size && (op<52 || (filters.requireTotal && localR(2)===0))) {
        const hiddenList=[...board.hidden];
        const nearSrc=hiddenList.filter(v=>ns[v].some(u=>srcSet.has(u) || ns[u].some(x=>srcSet.has(x))));
        const highOverlap=nearSrc.filter(v=>ns[v].filter(u=>!board.opening?.includes(u) || board.initialFlags?.includes(u)).length>=2);
        const pool=highOverlap.length && localR(2)===0 ? highOverlap : nearSrc.length && localR(3)!==0 ? nearSrc : hiddenList;
        const nextHidden=new Set(board.hidden);
        const flipCount=Math.min(pool.length,1+localR(3));
        for(let i=0;i<flipCount;i++) nextHidden.delete(pool[localR(pool.length)]);
        constructed++;
        return extractBestStep({...board,hidden:nextHidden,seed:id},targetLayer,filters,minScore,allowEsc);
      }

      const {used,clueCells,covered,bombs,initialFlags}=occupancyOf(board);
      const anchorSet=new Set([...srcList,...(base.wallStep?.safe??[]),...(base.wallStep?.mines??[])]);

      // Op C: 加权模式定向变异 — 翻转 1～2 格前沿雷位探索更大的不可约加权核心。
      if(targetLayer===1 && op>=82 && covered.size>=4) {
        const nearCovered=[...covered].filter(v=>ns[v].some(u=>srcSet.has(u)));
        const pool=nearCovered.length?nearCovered:[...covered];
        const nextBombs=bombs.slice();
        const flips=1+localR(2);
        for(let i=0;i<flips;i++) {
          const cell=pool[localR(pool.length)];
          if(!initialFlags?.includes(cell)) nextBombs[cell]=!nextBombs[cell];
        }
        const sealed=buildSealedBoard(w,h,ns,clueCells,covered,nextBombs,id,initialFlags);
        if(sealed) {
          constructed++;
          const res=extractBestStep({...sealed,hidden:new Set(board.hidden??[])},targetLayer,filters,minScore,allowEsc);
          if(res) return res;
        }
      }

      // Op D: 叠第二高阶核心或紧贴活跃核心的密簇。
      const tight=k%2===0, pick=localR(3);
      let added=false;
      if(targetLayer===2 && pick<2 && rawIntModules.length) {
        const i=hardIntIdx.length && localR(3)!==0 ? hardIntIdx[localR(hardIntIdx.length)] : localR(rawIntModules.length);
        const entry=getIntEntry(i);
        if(entry.vals.length) added=stampJunction(w,h,ns,entry.cat,entry.vals[localR(entry.vals.length)],localR,used,clueCells,covered,bombs,true,tight);
      } else if(targetLayer===1 && pick<2 && weightedCount) {
        added=stampWeightedCore(w,h,ns,localR,used,clueCells,covered,bombs,weightedCount,tight,topWeightedIdx,eliteWeightedIdx);
      }
      const clusterMax=Math.max(2,Math.min(12,Math.floor(area*0.12)));
      if(!added) added=stampCluster(w,h,ns,localR,used,clueCells,covered,bombs,2+localR(clusterMax),true,anchorSet);
      if(!added) return null;
      const sealed=buildSealedBoard(w,h,ns,clueCells,covered,bombs,id,initialFlags);
      if(!sealed) return null;
      constructed++;
      return extractBestStep(sealed,targetLayer,filters,minScore,allowEsc);
    }

    const preferTopCore=targetLayer===1 && (w>=10 && h>=10);
    for(let k=1;;k++) {
      const id=r(4294967296), localR=random(id^0x77a11);
      const minScore=best?.wallMetrics?.score??-Infinity;
      const eliteFloor=minScore-45;
      let candidate=null, route='wall';

      const probeTotal=(src,routeName)=>{
        const tryHide=filters.requireTotal || routeName==='wall-integer-splice' || routeName==='wall-weighted-gen' || (best && !best.wallMetrics?.usesTotal);
        if(!src || !tryHide) return null;
        if(routeName==='wall-linear-dense' && best) return null;
        const relaxed=extractBestStep(src,targetLayer,{...filters,requireTotal:false},-Infinity);
        if(!relaxed) return null;
        constructed++;
        const tries=!filters.requireTotal?1:routeName==='wall-linear-dense'?1:(!best && targetLayer===2?4:2);
        const res=tryHideClueForTotal(relaxed.board,targetLayer,filters,minScore,localR,relaxed.wallStep?.sources,tries);
        if(res) route=routeName+'-total';
        return res;
      };
      let rawForTotal=null;
      const hardFilter=filters.minClues>(targetLayer===1?7:4) || filters.minSets>(targetLayer===1?4:1) || filters.requireTotal;
      if(targetLayer===2) {
        if((best && k%4===0) || (hardFilter && k>=6 && k%6===0)) {
          const refBoard=pullRefBoard(id);
          if(refBoard) {rawForTotal=refBoard;constructed++;candidate=extractBestStep(refBoard,2,filters,eliteFloor,false);}
          route='wall-integer-splice';
        } else if(w>=10 && h>=10 && eliteWeightedIdx.length && k%5===0) {
          const used=new Uint8Array(area), clueCells=new Set(), covered=new Set(), bombs=Array(area).fill(false);
          if(stampWeightedCore(w,h,ns,localR,used,clueCells,covered,bombs,weightedCount,false,topWeightedIdx,eliteWeightedIdx)) {
            const sealed=buildSealedBoard(w,h,ns,clueCells,covered,bombs,id);
            if(sealed) {rawForTotal=sealed;constructed++;candidate=extractBestStep(sealed,2,filters,eliteFloor,false);}
          }
          route='wall-integer-core';
        } else {
          const pair=nextIntPair((!!best || hardFilter) && k%2===1);
          if(pair) {
            const used=new Uint8Array(area), clueCells=new Set(), covered=new Set(), bombs=Array(area).fill(false);
            if(stampJunction(w,h,ns,pair.cat,pair.val,localR,used,clueCells,covered,bombs,pair.shuffleBombs)) {
              if((best && k%2===0) || hardFilter || (pair.cat.owners.length>=5 && localR(2)===0)) {
                const tight=k%4===0;
                const extraIdx=hardIntIdx.length && localR(2)===0 ? hardIntIdx[localR(hardIntIdx.length)] : localR(rawIntModules.length);
                const entry=getIntEntry(extraIdx);
                if(!entry.vals.length || !stampJunction(w,h,ns,entry.cat,entry.vals[localR(entry.vals.length)],localR,used,clueCells,covered,bombs,true,tight)) {
                  stampCluster(w,h,ns,localR,used,clueCells,covered,bombs,2+localR(Math.min(8,Math.max(4,Math.floor(area*0.06)))),true);
                }
              }
              const sealed=buildSealedBoard(w,h,ns,clueCells,covered,bombs,id);
              if(sealed) {rawForTotal=sealed;constructed++;candidate=extractBestStep(sealed,2,filters,eliteFloor,false);}
            }
          }
          route='wall-integer';
        }
      } else if(targetLayer===1) {
        // 最高线索档核心（如 12 线索）验证仅需 ~200ms 且可产出 9～10 线索 / 5～6 多集合（分值 325～358），
        // 远强且远快于 pullRefBoard 的整局生成（0.8～3.3s，7～8 线索）；保留低频 pullRefBoard 作为多样性来源。
        const refEvery=preferTopCore?18:6;
        if(k>=refEvery && k%refEvery===0) {
          const refBoard=pullRefBoard(id);
          if(refBoard) {rawForTotal=refBoard;constructed++;candidate=extractBestStep(refBoard,1,filters,eliteFloor,false);}
          route='wall-weighted-gen';
        } else {
          const used=new Uint8Array(area), clueCells=new Set(), covered=new Set(), bombs=Array(area).fill(false);
          const useTop=(best || hardFilter || preferTopCore) ? topWeightedIdx : null;
          const useElite=(best || hardFilter || preferTopCore) ? eliteWeightedIdx : null;
          if(stampWeightedCore(w,h,ns,localR,used,clueCells,covered,bombs,weightedCount,false,useTop,useElite)) {
            if((((best?.wallMetrics?.clues??0)>=8) || hardFilter) && k%4===0) {
              if(!stampWeightedCore(w,h,ns,localR,used,clueCells,covered,bombs,weightedCount,true,useTop,useElite)) {
                stampCluster(w,h,ns,localR,used,clueCells,covered,bombs,2+localR(Math.min(8,Math.max(4,Math.floor(area*0.05)))),true);
              }
            }
            const sealed=buildSealedBoard(w,h,ns,clueCells,covered,bombs,id);
            if(sealed) {rawForTotal=sealed;constructed++;candidate=extractBestStep(sealed,1,filters,eliteFloor,false);}
          }
          route='wall-weighted';
        }
      } else {
        if(k>=8 && k%8===0) {
          const refBoard=pullRefBoard(id);
          if(refBoard) {rawForTotal=refBoard;constructed++;candidate=extractBestStep(refBoard,0,filters,eliteFloor,false);}
          route='wall-linear-dense';
        } else {
          const useDense=k%2===0 && denseOpeningSearch;
          const raw=useDense ? pullDenseOpening(id) : buildPlusOneCandidate(p,ns,id,k,localR,near);
          if(raw) {rawForTotal=raw;constructed++;candidate=extractBestStep(raw,0,filters,eliteFloor,false);}
          route=useDense?'wall-linear-overlap':'wall-linear';
        }
      }
      if(!candidate && rawForTotal) candidate=probeTotal(rawForTotal,route);

      const upgraded=consider(candidate,k,route);
      if(upgraded) yield {board:upgraded.board,report:upgraded.report,wallStep:upgraded.wallStep,wallMetrics:upgraded.wallMetrics,tried:k,passed,constructed,route:upgraded.route};
      else if(best) stagnant++;

      const shouldAmp=best && (targetLayer===1 && preferTopCore && (best.wallMetrics?.clues??0)<8 ? k%5===0 :
        (k%2===0 || k%3===0 || (targetLayer===1 && stagnant>=2)));
      if(shouldAmp) {
        const base=elite.length>1 && localR(3)!==0 ? elite[localR(elite.length)] : best;
        const amp=tryAmplifyFrom(base,id^0x31a,localR,eliteFloor,k);
        const ampUp=consider(amp,k,route+'-amp');
        if(ampUp) yield {board:ampUp.board,report:ampUp.report,wallStep:ampUp.wallStep,wallMetrics:ampUp.wallMetrics,tried:k,passed,constructed,route:ampUp.route};
      }

      yield {tried:k,passed,constructed,bestMetrics:best?.wallMetrics};
    }
  }

  return {wallMetrics,compareWallMetrics,generateWall};
}

if(typeof module!=='undefined') module.exports=makeGenerationWall;
