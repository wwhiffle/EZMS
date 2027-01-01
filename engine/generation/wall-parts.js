'use strict';

// 城墙模式的纯辅助构件：强度评分、筛选判断、局面封口与核心/密簇放置。
function makeGenerationWallParts(deps) {
  const {stepCost,coreLibrary,compactOverlap,construct}=deps;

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

  function wallShuffle(list,r) {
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

  // 惰性从 coreLibrary 抽取并放置加权核心；优先抽取最高线索档（eliteIndices）与次高档（topIndices）。
  function stampWeightedCore(w,h,ns,r,used,clueCells,covered,bombs,count,tight=false,topIndices=null,eliteIndices=null) {
    if(!count) return false;
    for(let attempt=0;attempt<28;attempt++) {
      const roll=r(20);
      const idx=eliteIndices?.length && roll<16 ? eliteIndices[r(eliteIndices.length)] :
        topIndices?.length && roll<19 ? topIndices[r(topIndices.length)] : r(count);
      const t=coreLibrary.template('weighted',idx);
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

  return {
    proofStructure,wallMetrics,compareWallMetrics,matchesFilters,buildSealedBoard,
    wallShuffle,occupancyOf,stampJunction,stampWeightedCore,stampCluster,buildPlusOneCandidate
  };
}

if(typeof module!=='undefined') module.exports=makeGenerationWallParts;
