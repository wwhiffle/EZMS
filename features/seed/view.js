'use strict';

function makeSeedView({$}) {
  function controls({game,editing=false,locked,draftMinesValid,draftTotals,canAutoSave=false,hasManual=false}) {
    $('importPosition').disabled=locked;
    // 旧值经核验后不可用时，先选一个可行值。未算完的草稿仍可保存。
    $('exportPosition').disabled=locked || !game || !draftMinesValid && draftTotals?.status==='complete';
    const saveButton=$('savePosition'), loadButton=$('loadPosition');
    if(saveButton) saveButton.disabled=!canAutoSave || locked || editing || !game || !!game.preview || !!game.numbers || game.state!=='playing';
    if(loadButton) loadButton.disabled=!canAutoSave || locked || !hasManual;
  }

  return {controls};
}

if(typeof module!=='undefined') module.exports=makeSeedView;
