'use strict';

function makeGenerationView({$,fields,timers=globalThis}) {
  // 开局成功的提示停留几秒后渐隐并隐藏，不一直遮挡棋盘；进度与错误提示保持显示。
  const linger=1000, fade=600;
  let pending;
  function cancelFade() {
    if(pending) timers.clearTimeout(pending);
    pending=undefined;
    $('searchCard').classList.remove('fading');
  }
  function saySearch(text,tone='') {
    const status=$('status'), card=$('searchCard');
    cancelFade();
    card.hidden=!text;
    status.textContent=text;
    status.dataset.tone=tone;
    if(!text || tone!=='success') return;
    pending=timers.setTimeout(()=>{
      card.classList.add('fading');
      pending=timers.setTimeout(()=>{pending=undefined;card.classList.remove('fading');card.hidden=true;},fade);
    },linger);
  }

  function showSearchControls(searching) {
    const cancel=$('cancel');
    cancel.classList.toggle('is-inactive',!searching);
    cancel.setAttribute('aria-hidden',String(!searching));
    cancel.disabled=!searching;
  }

  function syncWallMethod() {
    const isWall=!!$('levelWall')?.checked;
    const wrap=$('wallOptions');
    if(wrap) wrap.hidden=!isWall;
    for(const id of ['width','height']) {
      const input=$(id);
      if(!input) continue;
      input.min=isWall?'7':'6';
      if(isWall && Number(input.value)>0 && Number(input.value)<7) input.value='7';
    }
  }

  function controls({searching,busy,auto,canAccept=false,continuous=false}) {
    for(const id of fields) {
      const el=$(id);
      if(el) el.disabled=searching;
    }
    const generate=$('generate'), accept=$('acceptCandidate');
    const showAccept=searching && continuous;
    generate.hidden=showAccept;
    generate.disabled=searching || busy && !auto;
    if(accept) {
      accept.hidden=!showAccept;
      accept.disabled=!showAccept || !canAccept;
    }
    syncWallMethod();
    showSearchControls(searching);
  }
  function showMode(editing) { $('settings').hidden=editing; }

  return {saySearch,showSearchControls,controls,showMode,syncWallMethod};
}

if(typeof module!=='undefined') module.exports=makeGenerationView;
