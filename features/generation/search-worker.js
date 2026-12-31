'use strict';

const generationWorkerCode=`
onmessage = async ({data:{p,seed,originalTarget}}) => {
  try {
    let updated = -Infinity;
    const engine=makeMinesEngine();
    const continuous=p.level==='wall';
    // 城墙模式持续迭代更难的 1 回合候选，每次发现更强候选即上报，直到外部终止；
    // 其余档位在首个成功棋局（整局无猜、开局最少、结构合档）处结束。
    for (const result of engine.generate(p,seed,undefined,{originalTarget})) {
      if (result.board) {
        if (continuous) {
          postMessage({candidate:result});
          updated=performance.now();
          await new Promise(resolve=>setTimeout(resolve,0));
          continue;
        }
        postMessage({result:{...result,candidate:undefined}});
        // 交出前删问号：仍无猜且结构合档才保留；准备失败时沿用原棋局。
        const question=engine.prepareQuestions(result.board,p);
        postMessage({question:question.report.status==='passed' ? {...result,...question} : result,final:true});
        return;
      }
      if (performance.now() - updated >= 100) {
        const {candidate,closest,...progress}=result;
        postMessage({progress});
        updated=performance.now();
      }
      // 轮次之间让出事件循环，便于终止。
      if(continuous || originalTarget || p.w*p.h>=2500) await new Promise(resolve=>setTimeout(resolve,0));
    }
  }
  catch (error) { postMessage({error:error.message}); }
};
`;

if(typeof module!=='undefined') module.exports=generationWorkerCode;
