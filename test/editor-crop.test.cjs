const test=require('node:test');
const assert=require('node:assert/strict');
const engine=require('../engine/index');
const seeds=require('../features/seed/codec')(engine.adj);
const {makeMarkHistory}=require('../features/marking/model');
const {history:makeSelectionHistory}=require('../features/selection/model')(engine.adj);
const gameModel=require('../board/position-model')({engine,seeds,makeMarkHistory,makeSelectionHistory});
const makeEditorModel=require('../features/editor/model');

function makeEditor() {
  return makeEditorModel({engine,seeds,gameModel});
}

test('标雷模式从四个方向删除行列时正确平移雷位、开格、旗标、问号与笔记并重算数字',()=>{
  const editor=makeEditor();
  // 4x3 棋盘：
  // row 0: [雷(0), .,     .,     .]
  // row 1: [.,     雷(5), ?,     旗(7)]
  // row 2: [.,     .,     .,     雷(11)]
  const cells=['1','0','0','0','0','1','0','0','0','0','0','1'];
  const g=gameModel.positionGame(seeds.create(4,3,cells.join('')));
  g.visible[4]=g.board.clues[4]; // (0,1)
  g.visible[6]=g.board.clues[6]; // (2,1) 问号
  g.board.hidden=new Set([6]);
  g.flags.add(7); // (3,1)
  g.notes.edit('blue',[[9,{symbol:'x',level:1}]]); // (1,2)
  g.notes.edit('red',[[8,{symbol:'s',level:0}]]); // (0,2)
  g.notes.edit('archivedBlue',[[10,{symbol:'/',level:0}]]); // (2,2)

  // 从上面删除 1 行 -> 4x2，原 (0,0) 的雷被删掉，存活的 (0,1)->(0,0) 数字重算为 1
  const fromTop=gameModel.positionGame(editor.crop(g,'top',1));
  assert.equal(fromTop.board.w,4);
  assert.equal(fromTop.board.h,2);
  assert.equal(fromTop.board.mines,2);
  assert.deepEqual([...fromTop.board.bombs],[false,true,false,false,false,false,false,true]);
  assert.equal(fromTop.visible[0],1);
  assert.deepEqual([...fromTop.board.hidden],[2]);
  assert.deepEqual([...fromTop.flags],[3]);
  assert.deepEqual(fromTop.notes.layers.blue.get(5),{symbol:'x',level:1});
  assert.deepEqual(fromTop.notes.layers.red.get(4),{symbol:'/',level:0});
  assert.deepEqual(fromTop.notes.layers.archivedBlue.get(6),{symbol:'/',level:0});

  // 从下面删除 1 行 -> 4x2，原 (3,2) 的雷被删掉
  const fromBottom=gameModel.positionGame(editor.crop(g,'bottom',1));
  assert.equal(fromBottom.board.w,4);
  assert.equal(fromBottom.board.h,2);
  assert.equal(fromBottom.board.mines,2);
  assert.equal(fromBottom.visible[4],2);
  assert.deepEqual([...fromBottom.board.hidden],[6]);
  assert.deepEqual([...fromBottom.flags],[7]);
  assert.equal(fromBottom.notes.layers.blue.size,0);
  assert.equal(fromBottom.notes.layers.red.size,0);

  // 从左面删除 1 列 -> 3x3
  const fromLeft=gameModel.positionGame(editor.crop(g,'left',1));
  assert.equal(fromLeft.board.w,3);
  assert.equal(fromLeft.board.h,3);
  assert.equal(fromLeft.board.mines,2); // 原 (0,0) 雷被删
  assert.equal(fromLeft.board.bombs[3],true); // (1,1) -> (0,1)=3
  assert.deepEqual([...fromLeft.board.hidden],[4]); // (2,1) -> (1,1)=4
  assert.deepEqual([...fromLeft.flags],[5]); // (3,1) -> (2,1)=5
  assert.deepEqual(fromLeft.notes.layers.blue.get(6),{symbol:'x',level:1}); // (1,2)->(0,2)=6
  assert.equal(fromLeft.notes.layers.red.size,0); // (0,2) 被删

  // 从右面删除 2 列 -> 2x3
  const fromRight=gameModel.positionGame(editor.crop(g,'right',2));
  assert.equal(fromRight.board.w,2);
  assert.equal(fromRight.board.h,3);
  assert.equal(fromRight.board.mines,2); // 原 (3,2) 雷被删
  assert.equal(fromRight.flags.size,0); // (3,1) 被删
  assert.equal(fromRight.board.hidden?.size??0,0); // (2,1) 被删
  assert.equal(fromRight.visible[2],2); // (0,1) 仍在 (0,1)=2，周边 (0,0),(1,1) 两雷
  assert.deepEqual(fromRight.notes.layers.blue.get(5),{symbol:'x',level:1}); // (1,2)->(1,2)=5
});

test('数字草稿模式删除行列时保留数字、旗标、问号与笔记，并限制总雷数上限',()=>{
  const editor=makeEditor();
  // 4x3 数字草稿：
  // . 1 ? .
  // 2 . . 3
  // . 4 . .
  const g=gameModel.positionGame(seeds.numbers(4,3,10,'.1?.2..3.4..',[6]));
  g.notes.edit('blue',[[10,{symbol:'o',level:2}]]);
  const cropped=gameModel.positionGame(editor.crop(g,'top',1));
  assert.equal(cropped.board.w,4);
  assert.equal(cropped.board.h,2);
  assert.equal(cropped.board.mines,8); // 10 被钳制到 4x2=8
  assert.deepEqual(cropped.visible,[2,-1,-1,3,-1,4,-1,-1]);
  assert.deepEqual([...cropped.flags],[2]);
  assert.deepEqual(cropped.notes.layers.blue.get(6),{symbol:'o',level:2});

  const croppedLeft=gameModel.positionGame(editor.crop(g,'left',1));
  assert.equal(croppedLeft.board.w,3);
  assert.equal(croppedLeft.board.h,3);
  assert.equal(croppedLeft.board.mines,9);
  assert.deepEqual(croppedLeft.visible,[1,0,-1,-1,-1,3,4,-1,-1]);
  assert.deepEqual([...croppedLeft.board.hidden],[1]);
  assert.deepEqual([...croppedLeft.flags],[4]);
});

test('删除行列参数校验：拒绝非法方向、非正整数及删空整盘',()=>{
  const editor=makeEditor();
  const g=gameModel.positionGame(seeds.create(3,2,'000000'));
  assert.throws(()=>editor.crop(g,'center',1),/方向/);
  assert.throws(()=>editor.crop(g,'top',0),/正整数/);
  assert.throws(()=>editor.crop(g,'left',-1),/正整数/);
  assert.throws(()=>editor.crop(g,'right',1.5),/正整数/);
  assert.throws(()=>editor.crop(g,'bottom',NaN),/正整数/);
  assert.throws(()=>editor.crop(g,'top',2),/至少保留 1 行/);
  assert.throws(()=>editor.crop(g,'bottom',5),/至少保留 1 行/);
  assert.throws(()=>editor.crop(g,'left',3),/至少保留 1 列/);
  assert.throws(()=>editor.crop(g,'right',4),/至少保留 1 列/);
});
