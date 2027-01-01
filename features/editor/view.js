'use strict';

function makeEditorView({$}) {
  let shownDraftTotals;
  function showDraftMineTotals(result,selected,locked) {
    const select=$('draftMines');
    if(shownDraftTotals!==result || !select.options.length) {
      shownDraftTotals=result;
      const placeholder={complete:'请选择',invalid:'无可行值',budget:'尚未算出',error:'计算失败'}[result?.status]??'计算中…';
      const prompt=new Option(placeholder,'');
      prompt.disabled=true;
      const options=document.createDocumentFragment();
      options.append(prompt);
      for(const n of result?.values??[]) options.append(new Option(String(n),String(n)));
      select.replaceChildren(options);
      $('draftMineStatus').textContent=result?.status==='complete' ? `共 ${result.values.length} 个可行总雷数。` : placeholder;
    }
    select.value=selected===undefined?'':String(selected);
    select.disabled=locked || result?.status!=='complete';
  }

  function syncCropLabels(game,locked=false) {
    const edgeEl=$('cropEdge'), countEl=$('cropCount'), labelEl=$('cropCountLabel'), button=$('cropPosition');
    if(!edgeEl || !countEl || !button) return;
    const edge=edgeEl.value, isRow=edge==='top' || edge==='bottom';
    if(labelEl) labelEl.textContent=isRow?'行数':'列数';
    button.textContent=isRow?'删除行':'删除列';
    const max=game?.board ? Math.max(0,(isRow?game.board.h:game.board.w)-1) : 0;
    countEl.max=max>=1?String(max):'1';
    countEl.disabled=locked || max<1;
    button.disabled=locked || !game || max<1;
    button.title=game && max<1 ? (isRow?'当前只剩 1 行，无法继续删除':'当前只剩 1 列，无法继续删除') : '';
  }

  function showDraft(position) {
    $('editWidth').value=position.board.w;
    $('editHeight').value=position.board.h;
    $('mineTools').hidden=position.numbers;
    $('numberTools').hidden=!position.numbers;
    for(const button of $('editTools').querySelectorAll('[data-draft]')) button.setAttribute('aria-pressed',String((button.dataset.draft==='numbers')===position.numbers));
    syncCropLabels(position);
  }

  function controls({game,editing,locked,hasParkedGame,draftMinesValid,draftTotals}) {
    $('playPosition').disabled=locked || !game || game.board.mines===game.visible.length || !!(game.numbers && !game.witness);
    if(editing && game?.numbers) showDraftMineTotals(draftTotals,draftMinesValid ? game.board.mines : undefined,locked);
    for(const control of $('editorSettings').elements) control.disabled=locked;
    $('copyGamePosition').disabled=locked || !hasParkedGame;
    syncCropLabels(game,locked);
    const checkingDraft=editing && game?.numbers && (
      game.witness===undefined && !game.verification || !draftMinesValid && game.witness!==null
    );
    for(const button of $('editTools').querySelectorAll('button')) {
      const waitsForDraft=checkingDraft && button.dataset.draft==='mine';
      button.disabled=waitsForDraft || locked && !(editing && button.matches('[data-draft], [data-edit]'));
    }
  }
  function showMode(editing) {
    for(const id of ['editorSettings','editTools','draftProof','playPosition']) $(id).hidden=!editing;
  }

  return {showDraft,syncCropLabels,controls,showMode};
}

if(typeof module!=='undefined') module.exports=makeEditorView;
