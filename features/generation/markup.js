'use strict';

const generationMarkup = {
  'generation-settings': `
    <form id="settings" class="settings" autocomplete="off" novalidate aria-label="棋局设置">
      <label>宽度<input id="width" type="number" min="6" value="6" required></label>
      <label>高度<input id="height" type="number" min="6" value="6" required></label>
      <div class="form-actions"><button id="generate" class="primary" type="submit">生成棋局</button><button id="acceptCandidate" type="button" class="primary" hidden disabled>完成生成</button><button id="cancel" type="button" class="is-inactive" aria-hidden="true" disabled>取消</button></div>
      <fieldset id="difficultyLevel" class="level-switch">
        <legend>难度</legend>
        <label title="普通：全部 ±1 推理；每次生成抽取目标线索数，取贴近目标的局面"><input id="levelNormal" type="radio" name="level" value="normal" checked>普通</label>
        <label title="网络：纯二部随机生长局面；每次生成在线索带上抽取目标，取贴近目标的局面"><input id="levelNetwork" type="radio" name="level" value="network">网络</label>
        <label title="权解：尽量构造最多的加权线性局面，加权线性步数优先，其次峰值线索数，再次最难一轮"><input id="levelWeighted" type="radio" name="level" value="weighted">权解</label>
        <label title="数推：构造最多的整数推理局面，整数推理步数优先，其次峰值线索数，再次最难一轮"><input id="levelInteger" type="radio" name="level" value="integer">数推</label>
        <label title="密排：采用密排构造，单步多集合推理数最多的局面，其次最难一轮"><input id="levelDense" type="radio" name="level" value="dense">密排</label>
        <label title="城墙：单步极难谜题（≥7×7），全部尺寸均启用多核心拼接、邻接密簇叠加与去问号扩建，持续迭代至点击完成生成；攻克这一步即通关"><input id="levelWall" type="radio" name="level" value="wall">城墙</label>
      </fieldset>
      <div id="wallOptions" class="wall-options" hidden>
        <label class="wall-option">推理方法
          <select id="wallMethod" aria-label="城墙模式推理方法">
            <option value="random">随机</option>
            <option value="0">±1 推理</option>
            <option value="1">加权线性</option>
            <option value="2">整数推理</option>
          </select>
        </label>
        <label class="wall-option" title="要求这一步的最少线索证明必须用到总雷数"><input id="wallRequireTotal" type="checkbox">必须涉及总雷数</label>
        <label class="wall-option" title="筛选本步最少线索数不低于该值的局面">最少线索<input id="wallMinClues" type="number" min="3" max="60" value="3"></label>
        <label class="wall-option" title="筛选本步多集合数不低于该值的局面">最少多集合<input id="wallMinSets" type="number" min="0" max="60" value="0"></label>
      </div>
    </form>
`,
  'search-card': `
          <div id="searchCard" class="board-card search-card" hidden>
            <div class="search-summary">
              <p id="status" class="status" role="status" tabindex="0"></p>
            </div>
          </div>
`
};
