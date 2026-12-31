'use strict';

function makeGenerationFlow({$,engine,readDimensions,getGame,isAuto,isProofVisible,openWorker,onChange,gameRequests,say,saySearch,stopAuto,clearHint,render,positionGame,verificationSummary,mount,makePool,logicalCores,randomSeed,coreShards}) {
  // 权解档每次搜索随机换一片核心分片，生成线程启动时把它加入核心块（engine/cores/shards）。
  let shardCode='', loadingShard=false;
  const openSearchWorker=code=>openWorker(shardCode+code);
  function dismissSearchResult() {
    if(generation.searching) return;
    if(!$('searchCard').hidden) saySearch('');
  }
  // 当前最难一局的各项指标，每项一行（docs/difficulty-model.md）：先报本档结构，再按本档的比较顺序报指标，其余指标在后。
  const structures={normal:'全部 ±1 推理',network:'纯二部，全部 ±1 推理',weighted:'含加权线性',integer:'含整数推理',dense:'全部 ±1 推理'};
  const orders={normal:['sum','top','rounds','peak'],network:['peak','top','sum','rounds'],weighted:['weighted','peak','top','sum'],
    integer:['integer','peak','top','sum'],dense:['sets','top','peak','sum']};
  const layerNames=['±1','加权线性','整数推理'];
  function difficultyLines(report,p) {
    const a=engine.assessDifficulty(report.stepFacts), n=x=>Number(x.toFixed(1)), level=p?.level??'normal';
    const shown=q=>{const {layer,value}=a.highest(q);return `${n(value)}（${layerNames[layer]}）`;};
    const lines={sum:`各轮难度总和：${shown(1)}`,top:`最难一轮：${shown(Infinity)}`,rounds:`难轮数：${a.hardRounds}`,
      peak:`峰值线索数：${a.peakClues||report.clues}`,weighted:`加权线性步数：${a.weightedSteps}`,integer:`整数推理步数：${a.integerSteps}`,
      sets:`单步多集合数：${a.maxSets}`};
    const first=orders[level]??orders.normal;
    return [`本档结构：${engine.structureScore(a,level)===0?'已达标':'未达标'}（${structures[level]}）`,
      ...first.map(k=>lines[k]),...Object.keys(lines).filter(k=>!first.includes(k)).map(k=>lines[k])];
  }
  // 城墙模式每次搜索保存启动前棋局，以便取消时恢复。
  let previousGame=null, hasPrevious=false;
  function wallLines(m) {
    if(!m) return [];
    return [
      `步数：1（单步挑战）`,
      `本步最少线索：${m.clues}`,
      `本步多集合数：${m.sets}`,
      ...(m.depth!==undefined?[`本步推导深度：${m.depth}`]:[]),
      `本步结论格数：${m.targets}`,
      `涉及总雷数：${m.usesTotal?'是':'否'}`,
      `城墙强度：${m.score}`,
      ...(m.presetFlags?[`预置已知旗：${m.presetFlags}`]:[])
    ];
  }
  function wallProgressText({tried,passed},best) {
    if(!best?.wallMetrics) return `正在构造城墙 · 已搜索 ${tried} 轮，${passed} 局验证通过`;
    return [`正在持续强化城墙 · 已搜索 ${tried} 轮，已验证 ${passed} 局`,
      ...wallLines(best.wallMetrics),'点击「完成生成」停止迭代并开始挑战'].join('\n');
  }
  function generationProgress({tried,passed}) {
    return `已搜索 ${tried} 轮，${passed} 局无猜验证通过`;
  }

  function readSettings() {
    // 生成棋局的边长下限：更小的棋盘无法稳定构造需要推理且互不重复的局面。
    const {w,h}=readDimensions('width','height',6);
    const level=$('settings').querySelector('input[name="level"]:checked')?.value??'normal';
    return {w,h,level};
  }

  const generation=makePool({
    rank:engine.generationRanking,scheduleFor:engine.generationSchedule,
    compareWall:engine.compareWallMetrics,
    logicalCores,randomSeed,openWorker:openSearchWorker,
    onChange,
    onStart:p=>saySearch(p?.level==='wall'?'正在构造城墙':'正在构造开局'),
    onProgress(progress,best) {
      saySearch(generation.continuous?wallProgressText(progress,best):generationProgress(progress));
    },
    onCandidate(best,p,progress) {
      if(p?.level!=='wall') return;
      mountGenerated(best,p,wallProgressText(progress,best),true);
    },
    onFailure(kind,detail) {
      if(hasPrevious) { mount(previousGame); previousGame=null; hasPrevious=false; }
      const message=kind==='startup' ? '浏览器无法启动生成任务。请用 Edge 或 Chrome 打开本页。' :
        kind==='search' ? `本次生成中止：${detail}` : `生成任务无法运行。${getGame() ? '当前棋局已保留。' : ''}`;
      saySearch(message,'error');
    },
    // 成功后照常显示难度统计；城墙模式不泄露推理层次信息。
    onResult(result,p,tried,passed) {
      previousGame=null; hasPrevious=false;
      if(p?.level==='wall') {
        mountGenerated(result,p,[`已完成城墙生成 · 共搜索 ${tried} 轮，已验证 ${passed??result.passed??1} 局`,...wallLines(result.wallMetrics)].join('\n'),false);
        return;
      }
      mountGenerated(result,p,[`已开局 · 共搜索 ${tried} 轮，无猜验证通过`,...difficultyLines(result.report,p)].join('\n'),false);
    }
  });

  function generate(e) {
    e?.preventDefault();
    if (loadingShard || generation.searching || gameRequests.busy && !isAuto()) return;
    let p;
    try { p = readSettings(); } catch (error) { saySearch(error.message, 'error'); return; }
    shardCode='';
    if(p.level==='wall') {
      if(p.w<7 || p.h<7) {
        saySearch('城墙模式支持 7×7 及以上棋盘（确保三种推理方法均可生成最难配置）。','error');
        return;
      }
      const choice=$('wallMethod')?.value??'random';
      const minClues=Math.max(3,Math.min(30,Number($('wallMinClues')?.value)||3));
      const minSets=Math.max(0,Math.min(20,Number($('wallMinSets')?.value)||0));
      const requireTotal=!!$('wallRequireTotal')?.checked;
      const pool=[0,1,2];
      const chosen=choice==='random' ? pool[randomSeed()%pool.length] : Number(choice);
      p={...p,wallLayer:chosen,wallMethod:choice,wallMinClues:minClues,wallMinSets:minSets,wallRequireTotal:requireTotal};
    }
    const needShard=(p.level==='weighted' || (p.level==='wall' && p.wallLayer===1)) && coreShards?.count();
    if(!needShard) {startSearch(p);return;}
    loadingShard=true;
    saySearch(p.level==='wall'?'正在构造城墙':'正在载入权解核心');
    coreShards.pick().then(block=>{
      loadingShard=false;
      if(block) shardCode=`coreBlocks.push(${JSON.stringify(block)});\n`;
      startSearch(p);
    });
  }

  function startSearch(p) {
    stopAuto();
    if(isProofVisible()) {
      clearHint();
      render();
    }
    say('');
    if(p.level==='wall') { previousGame=getGame()??null; hasPrevious=true; }
    else { previousGame=null; hasPrevious=false; }
    generation.start(p);
  }

  function mountGenerated({board,report,wallStep},p,message,preview=false) {
    if(!report.openingMinimum) {saySearch('首步最少线索验证未通过，放弃该局，请重新生成。','error'); return;}
    const flags=board.initialFlags??[];
    const position=positionGame({board,flags},p);
    if(flags.length) position.proven=new Set(flags);
    if(preview) position.preview=true;
    if(wallStep) {
      position.wallStep=wallStep;
      position.openingVerification={
        ...verificationSummary(report),
        peakClues:wallStep.clues,
        multiSets:wallStep.sets,
        multiSteps:wallStep.clues>=3?1:0,
        multiClueRatio:wallStep.clues>=3?1:0
      };
    } else {
      position.openingVerification=verificationSummary(report);
    }
    mount(position);
    saySearch(message,preview?'':'success');
  }

  $('difficultyLevel')?.addEventListener('change',()=>onChange?.());
  $('settings').addEventListener('submit',generate);
  const acceptButton=$('acceptCandidate');
  if(acceptButton) acceptButton.onclick=()=>{
    if(!generation.canAccept) return;
    generation.accept();
  };
  $('cancel').onclick = () => {
    const restore=hasPrevious, prev=previousGame;
    previousGame=null; hasPrevious=false;
    generation.stop();
    if(restore && getGame()?.preview) mount(prev);
    saySearch(`已取消生成。${getGame() ? '当前棋局已保留。' : ''}`);
  };
  return {generation,dismissSearchResult};
}

if(typeof module!=='undefined') module.exports=makeGenerationFlow;
