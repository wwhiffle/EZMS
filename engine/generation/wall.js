'use strict';

// 城墙模式（单步极难谜题）：面向全部允许尺寸（≥7×7，无 10×10 限制），
// 按玩家所选推理方法（或随机）与难度筛选条件（必须涉及总雷数、最少线索、最少多集合），
// 通过多核心拼接、邻接高密簇叠加与去问号扩建持续迭代强化，直到玩家点击「完成生成」。
function makeGenerationWall(deps) {
  const {
    adj,random,verify,stepCost,opening,
    coreLibrary,catalog,candidates,
    compactOverlap,construct,denseOpeningSearch,nearbyClues,generate
  }=deps;

  const symmetries=[[1,0,0,1],[0,1,-1,0],[-1,0,0,-1],[0,-1,1,0],[-1,0,0,1],[1,0,0,-1],[0,1,1,0],[0,-1,-1,0]];

  function proofStructure(mv) {
    if(!mv) return {kind:'unknown',depth:0,nodes:0,maxWeight:1,weightExcess:0,floorCount:0,slack:0};
    const kind=mv.kind??'linear', slack=Math.max(0,mv.slack??0), nodes=Array.isArray(mv.nodes)?mv.nodes.length:0;
    if(kind==='count') return {kind,depth:0,nodes,maxWeight:1,weightExcess:0,floorCount:0,slack};
    if(kind==='difference') return {kind,depth:1,nodes,maxWeight:1,weightExcess:0,floorCount:0,slack};
    let depth=0, floorCount=0;
    const weights=new Map();
    if(mv.inequality) {
      const walk=r=>{
        if(!r) return 0;
        if(r.kind==='floor') floorCount++;
        if(r.kind==='equation') {weights.set(r.row?.source,(weights.get(r.row?.source)??0)+(r.k??1));return 0;}
        return r.row?0:1+Math.max(walk(r.a),r.b?walk(r.b):0);
      };
      const treeDepth=walk(mv.inequality);
      depth=mv.depth??treeDepth;
    } else depth=mv.depth??(kind==='enumeration'?2:0);
    let maxWeight=1, weightExcess=0;
    for(const w of weights.values()) {const a=Math.abs(w);if(a>maxWeight) maxWeight=a;if(a>1) weightExcess+=a-1;}
    return {kind,depth,nodes,maxWeight,weightExcess,floorCount,slack};
  }

  // 单步城墙综合强度分：优先最少线索、多集合、总雷数、推导深度与技巧复杂度，聚焦少结论格，不因无关暗格加分。
  function wallMetrics(board,fact,mv) {
    const clues=fact.clues??0, sets=fact.sets??0, usesTotal=!!fact.total, cost=Number(stepCost(fact).toFixed(1));
    const safe=mv.safe??(mv.value?[]:mv.vs)??[], mines=mv.mines??(mv.value?mv.vs:[])??[], targets=safe.length+mines.length;
    const covered=board.w*board.h-(board.opening?.length??0), presetFlags=board.initialFlags?.length??0;
    const {kind,depth,nodes,maxWeight,weightExcess,floorCount,slack}=proofStructure(mv);
    const techBonus=kind==='enumeration'?22:kind==='cut'||floorCount>0?16+Math.min(12,floorCount*6):
      kind==='resolution'?12+Math.min(18,Math.floor(nodes/3)*2):(slack>0?Math.min(14,6+slack*4):0)+Math.min(16,weightExcess*3);
    const focusBonus=targets===1?6:targets===2?3:-Math.min(18,Math.max(0,targets-3)*3);
    const score=Number((clues*16+sets*22+(usesTotal?28:0)+depth*3.5+techBonus+focusBonus-presetFlags*1.5).toFixed(1));
    return {steps:1,rounds:1,clues,sets,peakClues:clues,maxSets:sets,targets,usesTotal,depth,proofKind:kind,nodes,maxWeight,floorCount,slack,stepCost:cost,covered,presetFlags,layer:fact.layer,score};
  }

  function compareWallMetrics(a,b) {
    if(!b) return 1;
    if(!a) return -1;
    return (a.score-b.score) || ((a.depth??0)-(b.depth??0)) || (a.clues-b.clues) || (a.sets-b.sets) ||
      (Number(a.usesTotal)-Number(b.usesTotal)) || (b.targets-a.targets) || (b.presetFlags-a.presetFlags) || (a.stepCost-b.stepCost);
  }

  function matchesFilters(fact,minClues,minSets,requireTotal) {
    if((fact.clues??0)<minClues) return false;
    if((fact.sets??0)<minSets) return false;
    if(requireTotal && !fact.total) return false;
    return true;
  }

  function buildSealedBoard(w,h,ns,clueCells,covered,bombs,seed,initialFlags) {
    const clues=ns.map(row=>row.reduce((s,v)=>s+Number(bombs[v]),0));
    const mines=bombs.reduce((s,v)=>s+Number(v),0);
    if(mines<=0 || mines>=w*h) return null;
    const openingCells=[], hidden=new Set();
    for(let v=0;v<w*h;v++) {
      if(covered.has(v) || bombs[v]) continue;
      openingCells.push(v);
      if(!clueCells.has(v) && ns[v].some(u=>covered.has(u))) hidden.add(v);
    }
    if(!openingCells.length || !covered.size) return null;
    const keptFlags=initialFlags?.length ? initialFlags.filter(v=>covered.has(v) && bombs[v]) : [];
    return {w,h,ns,bombs,clues,opening:openingCells,mines,hidden,seed,fixedLayout:true,...(keptFlags.length?{initialFlags:keptFlags}:{})};
  }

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

  function extractBestStep(srcBoard,targetLayer,filters,minScore=-Infinity) {
    if(!srcBoard || !srcBoard.opening?.length) return null;
    const flags=new Set(srcBoard.initialFlags??[]);
    const q={w:srcBoard.w,h:srcBoard.h,mines:srcBoard.mines,...(srcBoard.hidden?.size?{hidden:srcBoard.hidden}:{})};
    const rep=verify(srcBoard,q,{certify:true,trace:true,marks:flags,flags});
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
    for(let j=0;j<Math.min(3,scored.length);j++) {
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
    const order=shuffle(pool,localR), tries=Math.min(order.length,maxTries);
    for(let t=0;t<tries;t++) {
      const nextHidden=new Set(hidden);
      nextHidden.add(order[t]);
      if(localR(3)===0 && order.length>1) nextHidden.add(order[(t+1)%order.length]);
      const res=extractBestStep({...srcBoard,hidden:nextHidden},targetLayer,filters,minScore);
      if(res) return res;
    }
    return null;
  }

  function shuffle(list,r) {
    const copy=list.slice();
    for(let i=copy.length-1;i>0;i--) {const j=r(i+1);[copy[i],copy[j]]=[copy[j],copy[i]];}
    return copy;
  }

  function occupancyOf(board) {
    const area=board.w*board.h, used=new Uint8Array(area);
    const openSet=new Set(board.opening??[]), clueCells=new Set(), covered=new Set();
    const flags=board.initialFlags??[];
    for(let v=0;v<area;v++) {
      if(!openSet.has(v)) {covered.add(v);used[v]=1;}
      else if(!board.hidden?.has(v) && board.ns[v].some(u=>!openSet.has(u))) {clueCells.add(v);used[v]=1;}
    }
    for(const v of flags) {covered.add(v);used[v]=1;}
    return {used,clueCells,covered,bombs:board.bombs.slice(),initialFlags:flags};
  }

  // 放置摆法表整数模块；tight=true 时允许与已有模块邻接融合，小棋盘也能叠加双模块。
  function stampJunction(w,h,ns,cat,val,r,used,clueCells,covered,bombs,shuffleBombs=true,tight=false) {
    const [a,b,c,d]=symmetries[r(8)], at=([x,y])=>[a*x+b*y,c*x+d*y];
    const pts=[...cat.owners,...cat.regions.flatMap(rg=>rg.points)].map(at);
    const mx=Math.min(...pts.map(q=>q[0])), my=Math.min(...pts.map(q=>q[1]));
    const span=Math.max(...pts.map(q=>q[0]))-mx, height=Math.max(...pts.map(q=>q[1]))-my;
    if(span>=w || height>=h) return false;
    const px=r(w-span), py=r(h-height), cell=pt=>{const [x0,y0]=at(pt);return (y0-my+py)*w+x0-mx+px;};
    const owners=cat.owners.map(cell), regCells=cat.regions.map(rg=>rg.points.map(cell)), all=[...owners,...regCells.flat()];
    if(used && all.some(v=>used[v] || (!tight && ns[v].some(u=>used[u])))) return false;
    if(used) for(const v of all) used[v]=1;
    for(const v of owners) clueCells.add(v);
    regCells.forEach((cells,j)=>{
      const order=cells.slice();
      for(let i=0;i<order.length;i++) {
        if(shuffleBombs) {const q=i+r(order.length-i);[order[i],order[q]]=[order[q],order[i]];}
        covered.add(order[i]);bombs[order[i]]=i<val.sample[j];
      }
    });
    return true;
  }

  // 惰性从 coreLibrary 抽取并放置加权核心；tight=true 时允许与已有核心贴边耦合。
  function stampWeightedCore(w,h,ns,r,used,clueCells,covered,bombs,count,tight=false) {
    if(!count) return false;
    for(let attempt=0;attempt<28;attempt++) {
      const t=coreLibrary.template('weighted',r(count));
      if(!t) continue;
      const [a,b,c,d]=symmetries[r(8)], pts=t.map(([x,y,k])=>[a*x+b*y,c*x+d*y,k]);
      const mx=Math.min(...pts.map(q=>q[0])), my=Math.min(...pts.map(q=>q[1]));
      const span=Math.max(...pts.map(q=>q[0]))-mx, height=Math.max(...pts.map(q=>q[1]))-my;
      if(span>=w || height>=h) continue;
      const px=r(w-span), py=r(h-height), cells=pts.map(([x,y,k])=>[(y-my+py)*w+x-mx+px,k]);
      if(used && cells.some(([v])=>used[v] || (!tight && ns[v].some(u=>used[u])))) continue;
      if(used) for(const [v] of cells) used[v]=1;
      for(const [v,k] of cells) if(k==='0') clueCells.add(v); else {covered.add(v);bombs[v]=k==='*';}
      return true;
    }
    return false;
  }

  // 在空白区放一个高交叠线索簇；allowTouch=true 时优先贴合活跃核心前沿叠加耦合，冲高线索、深度与多集合数。
  function stampCluster(w,h,ns,r,used,clueCells,covered,bombs,targetClues,allowTouch=false,anchorSet=null) {
    const area=w*h, candidates=[], preferred=[];
    if(allowTouch && covered.size) for(let v=0;v<area;v++) {
      if(clueCells.has(v) || covered.has(v) || bombs[v] || !ns[v].some(u=>covered.has(u))) continue;
      candidates.push(v);
      if(anchorSet?.size && ns[v].some(u=>anchorSet.has(u) || ns[u].some(x=>anchorSet.has(x)))) preferred.push(v);
    }
    const pool=preferred.length?preferred:candidates;
    for(let attempt=0;attempt<12;attempt++) {
      const seedCell=pool.length?pool[r(pool.length)]:r(area);
      if(!allowTouch && used && (used[seedCell] || ns[seedCell].some(u=>used[u]))) continue;
      if(clueCells.has(seedCell) || covered.has(seedCell)) continue;
      const picked=[seedCell], inPicked=new Set([seedCell]);
      while(picked.length<targetClues) {
        const frontier=[];
        for(const u of picked) for(const v of ns[u]) {
          if(inPicked.has(v) || clueCells.has(v) || covered.has(v)) continue;
          if(!allowTouch && used && (used[v] || ns[v].some(x=>used[x]))) continue;
          frontier.push(v);
        }
        if(!frontier.length) break;
        const pick=frontier[r(frontier.length)];
        picked.push(pick); inPicked.add(pick);
      }
      if(!allowTouch && picked.length<4 || allowTouch && picked.length<1) continue;
      const reg=new Set();
      for(const u of picked) for(const v of ns[u]) if(!inPicked.has(v) && !clueCells.has(v) && !covered.has(v)) reg.add(v);
      if(!allowTouch && (reg.size<5 || used && [...reg].some(v=>used[v] || ns[v].some(x=>used[x])))) continue;
      const rate=30+r(36);
      if(used) { for(const u of picked) used[u]=1; for(const v of reg) used[v]=1; }
      for(const u of picked) clueCells.add(u);
      for(const v of reg) { covered.add(v); bombs[v]=r(100)<rate; }
      return true;
    }
    return false;
  }

  function buildPlusOneCandidate(p,ns,id,k,r,near) {
    const area=p.w*p.h;
    if(k%3===0 && compactOverlap && construct) {
      const mines=Math.max(4,Math.min(area-6,Math.round(area*(0.24+r(20)/100))));
      const list=compactOverlap(p,ns,near,id,mines,true);
      const built=list?.length && construct(p,id,ns,mines,list[r(list.length)],undefined,true,{simple:true});
      if(built?.bombs) return {...built,fixedLayout:true};
    }
    const clueCells=new Set(), covered=new Set(), bombs=Array(area).fill(false);
    const count=4+r(Math.max(2,Math.min(12,Math.max(7,Math.floor(area*0.16)))-3));
    return stampCluster(p.w,p.h,ns,r,null,clueCells,covered,bombs,count,false) ? buildSealedBoard(p.w,p.h,ns,clueCells,covered,bombs,id) : null;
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

    // 整数模块按 k=4 → k=5 → k=6 → k=7 → k=3 排序并惰性缓存 catalog。
    const orderRank=k=>k===4?0:k===5?1:k===6?2:k===7?3:4;
    const rawIntModules=shuffle(candidates(2),r).sort((a,b)=>orderRank(a.k)-orderRank(b.k));
    const intCache=new Map();
    function getIntEntry(idx) {
      if(!intCache.has(idx)) {
        const m=rawIntModules[idx], cat=catalog(m);
        const vals=shuffle(cat.sealed.filter(s=>s.layer===2),r);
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
    let best=null, passed=0, constructed=0;

    function consider(result,k,route) {
      if(!result?.board || !result?.wallMetrics || !result?.wallStep) return null;
      const key=layoutKey(result.board);
      if(seen.has(key)) return null;
      if(seen.size>=4096) seen.delete(seen.values().next().value);
      seen.add(key);
      passed++;
      if(!best || compareWallMetrics(result.wallMetrics,best.wallMetrics)>0) {
        best={...result,tried:k,passed,constructed,route};
        return best;
      }
      return null;
    }

    let refGen, refLevel=targetLayer===2?'integer':targetLayer===1?'weighted':'dense', denseBox;
    function pullDenseOpening(id) {
      if(!denseOpeningSearch) return null;
      const maxPeak=Math.min(16,Math.max(8,Math.floor(Math.min(w,h)*1.2)));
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
        if(next.value?.tried>=12) {refGen=undefined;return null;}
      }
      return null;
    }

    // 在当前最佳城墙上扩建（含切片局）：紧贴活跃推理前沿叠第二核心/高密簇、隐藏线索迫使引入总雷数，或揭开边界问号格。
    function tryAmplifyBest(id,localR,minScore,k) {
      if(!best) return null;
      const {board}=best;
      if(localR(best.wallMetrics?.usesTotal?4:2)===0) {
        constructed++;
        const hid=tryHideClueForTotal({...board,seed:id},targetLayer,filters,minScore,localR,best.wallStep?.sources);
        if(hid) return hid;
      }
      if(board.hidden?.size && (localR(3)===0 || (filters.requireTotal && localR(2)===0))) {
        const hiddenList=[...board.hidden];
        const srcSet=new Set((best.wallStep?.sources??[]).filter(v=>v>=0));
        const nearSrc=hiddenList.filter(v=>ns[v].some(u=>srcSet.has(u) || ns[u].some(x=>srcSet.has(x))));
        const pool=nearSrc.length && localR(2)===0 ? nearSrc : hiddenList;
        const nextHidden=new Set(board.hidden);
        const flipCount=Math.min(pool.length,1+localR(3));
        for(let i=0;i<flipCount;i++) nextHidden.delete(pool[localR(pool.length)]);
        constructed++;
        return extractBestStep({...board,hidden:nextHidden,seed:id},targetLayer,filters,minScore);
      }
      const {used,clueCells,covered,bombs,initialFlags}=occupancyOf(board);
      const tight=k%2===0, pick=localR(3);
      const anchorSet=new Set([...(best.wallStep?.sources??[]).filter(v=>v>=0),...(best.wallStep?.safe??[]),...(best.wallStep?.mines??[])]);
      let added=false;
      if(targetLayer===2 && pick<2 && rawIntModules.length) {
        const i=hardIntIdx.length && localR(3)!==0 ? hardIntIdx[localR(hardIntIdx.length)] : localR(rawIntModules.length);
        const entry=getIntEntry(i);
        if(entry.vals.length) added=stampJunction(w,h,ns,entry.cat,entry.vals[localR(entry.vals.length)],localR,used,clueCells,covered,bombs,true,tight);
      } else if(targetLayer===1 && pick<2 && weightedCount) {
        added=stampWeightedCore(w,h,ns,localR,used,clueCells,covered,bombs,weightedCount,tight);
      }
      if(!added) added=stampCluster(w,h,ns,localR,used,clueCells,covered,bombs,2+localR(Math.max(2,Math.min(7,Math.floor(area*0.1)))),true,anchorSet);
      if(!added) return null;
      const sealed=buildSealedBoard(w,h,ns,clueCells,covered,bombs,id,initialFlags);
      if(!sealed) return null;
      constructed++;
      return extractBestStep(sealed,targetLayer,filters,minScore);
    }

    for(let k=1;;k++) {
      const id=r(4294967296), localR=random(id^0x77a11);
      const minScore=best?.wallMetrics?.score??-Infinity;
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
          if(refBoard) {rawForTotal=refBoard;constructed++;candidate=extractBestStep(refBoard,2,filters,minScore);}
          route='wall-integer-splice';
        } else {
          const pair=nextIntPair((!!best || hardFilter) && k%2===1);
          if(pair) {
            const used=new Uint8Array(area), clueCells=new Set(), covered=new Set(), bombs=Array(area).fill(false);
            if(stampJunction(w,h,ns,pair.cat,pair.val,localR,used,clueCells,covered,bombs,pair.shuffleBombs)) {
              // 首局命中后、筛选更高或放置 k≥5 核心时耦合第二模块/邻接簇，防止总雷数直接降层并推高复杂度。
              if((best && k%2===0) || hardFilter || (pair.cat.owners.length>=5 && localR(2)===0)) {
                const tight=k%4===0;
                const extraIdx=hardIntIdx.length && localR(2)===0 ? hardIntIdx[localR(hardIntIdx.length)] : localR(rawIntModules.length);
                const entry=getIntEntry(extraIdx);
                if(!entry.vals.length || !stampJunction(w,h,ns,entry.cat,entry.vals[localR(entry.vals.length)],localR,used,clueCells,covered,bombs,true,tight)) {
                  stampCluster(w,h,ns,localR,used,clueCells,covered,bombs,2+localR(4),true);
                }
              }
              const sealed=buildSealedBoard(w,h,ns,clueCells,covered,bombs,id);
              if(sealed) {rawForTotal=sealed;constructed++;candidate=extractBestStep(sealed,2,filters,minScore);}
            }
          }
          route='wall-integer';
        }
      } else if(targetLayer===1) {
        if((best || hardFilter) && k>=6 && k%6===0) {
          const refBoard=pullRefBoard(id);
          if(refBoard) {rawForTotal=refBoard;constructed++;candidate=extractBestStep(refBoard,1,filters,minScore);}
          route='wall-weighted-gen';
        } else {
          const used=new Uint8Array(area), clueCells=new Set(), covered=new Set(), bombs=Array(area).fill(false);
          if(stampWeightedCore(w,h,ns,localR,used,clueCells,covered,bombs,weightedCount)) {
            // 首局命中后全尺寸尝试双核心叠加（含紧邻耦合）或邻接线索簇融合，突破单核心模板上限。
            if((best || hardFilter) && k%2===0) {
              const tight=k%4===0;
              if(!stampWeightedCore(w,h,ns,localR,used,clueCells,covered,bombs,weightedCount,tight)) {
                stampCluster(w,h,ns,localR,used,clueCells,covered,bombs,2+localR(5),true);
              }
            }
            const sealed=buildSealedBoard(w,h,ns,clueCells,covered,bombs,id);
            if(sealed) {rawForTotal=sealed;constructed++;candidate=extractBestStep(sealed,1,filters,minScore);}
          }
          route='wall-weighted';
        }
      } else {
        if(k>=8 && k%8===0) {
          const refBoard=pullRefBoard(id);
          if(refBoard) {rawForTotal=refBoard;constructed++;candidate=extractBestStep(refBoard,0,filters,minScore);}
          route='wall-linear-dense';
        } else {
          const useDense=k%2===0 && denseOpeningSearch;
          const raw=useDense ? pullDenseOpening(id) : buildPlusOneCandidate(p,ns,id,k,localR,near);
          if(raw) {rawForTotal=raw;constructed++;candidate=extractBestStep(raw,0,filters,minScore);}
          route=useDense?'wall-linear-overlap':'wall-linear';
        }
      }
      if(!candidate && rawForTotal) candidate=probeTotal(rawForTotal,route);

      const upgraded=consider(candidate,k,route);
      if(upgraded) yield {board:upgraded.board,report:upgraded.report,wallStep:upgraded.wallStep,wallMetrics:upgraded.wallMetrics,tried:k,passed,constructed,route:upgraded.route};

      if(best && (k%2===0 || k%3===0)) {
        const amp=tryAmplifyBest(id^0x31a,localR,minScore,k);
        const ampUp=consider(amp,k,route+'-amp');
        if(ampUp) yield {board:ampUp.board,report:ampUp.report,wallStep:ampUp.wallStep,wallMetrics:ampUp.wallMetrics,tried:k,passed,constructed,route:ampUp.route};
      }

      yield {tried:k,passed,constructed,bestMetrics:best?.wallMetrics};
    }
  }

  return {wallMetrics,compareWallMetrics,generateWall};
}

if(typeof module!=='undefined') module.exports=makeGenerationWall;
