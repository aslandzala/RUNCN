import { increaseDefaultBufferSize } from '@src/infrastructure/prun-ui/buffer-sizes';

// BS（基地信息页）默认 610×300，内容却只有两百来像素高：三个小标题各占一整行，
// 生产力概览与建筑图标纵向堆叠，右侧还被裁掉一截（内容比窗口宽，上下文里的
// WAREHOUSE 键看不到）。这里在样式层面压缩密度，不移除任何信息：
//   · 三个标题改 11px 内联，不再独占一行
//   · 生产力概览与建筑图标改成左右两列（窗口本来就宽，右半边一直空着）
//   · 「当前生产力」列头缩短成「当前」；满意度只留百分比，去掉进度条
//   · 列头「当前生产力」改「当前」、ⓘ 气泡向上弹（否则被窗口底边裁掉）
//   · 建筑图标 34px → 30px（长宽一起收，ticker 字号 11px → 8px 才放得下三字符）
//   · 内容窄于 520px（拖窄或嵌进 FB 槽位）退回上下堆叠
//
// 为什么不用 applyRawCssRule：它会把整段包进 `.refined-prun { … }`，其中的
// @container 会被解析成空规则（实测 CSSContainerRule 的 cssText 是 `@container (…) { }`）。
// 这里直接注入独立 <style>，自己带 `html.refined-prun` 前缀，选择器按标准写法生效。
// 样式与默认高度都由 init() 落地：XIT SET 里关掉本功能即恢复原生布局与 610×300。
const STYLE_ID = 'rp-bs-compact';
const NARROW_ATTR = 'data-rp-bs-narrow';
/** 内容窄于此值才退回单列：420 时两列各约 204px，表格五列仍放得下；
 *  再宽就保持并排——原来定 520 太保守，窗口稍窄一点就跳成上下堆叠。 */
const NARROW_MAX_WIDTH = 420;

/** 只认「直接包着上下文按钮栏」的那层容器，避免嵌套容器被重复套上 grid。 */
const CONTAINER = "[class*='Site__container___']:has(> [class*='ActionBar__container'])";

// 用命名区域而不是 nth-child：另一条规则（advanced 的 bs-hide-overview）可能把
// 「概览」那两行 display:none 掉，序号会变，命名区域不受影响。
const CSS = `
/* ── 上下文按钮栏：单行 22px，不再换行撑高 ── */
html.refined-prun [class*='ActionBar__container'] {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 3px;
  padding: 0;
  height: auto;
  min-height: 24px;
  overflow: hidden;
}

html.refined-prun [class*='ActionBar__container'] button {
  flex: 0 0 auto;
  width: auto;
  min-width: 0;
  height: 22px;
  min-height: 22px;
  padding: 0 5px;
  font-size: 10.5px;
  line-height: 1;
  white-space: nowrap;
}

/* ── 小标题：11px 内联，与下面内容贴紧 ── */
html.refined-prun [class*='Site__infoHeader'],
html.refined-prun [class*='Site__workforcesHeader'],
html.refined-prun [class*='Site__header___'] {
  margin: 2px 0 0;
  padding: 0;
  font-size: 11px;
  line-height: 1.1;
}

/* ── 概览值 ── */
html.refined-prun [class*='Site__info___'] {
  padding: 0;
  font-size: 11px;
  line-height: 1.25;
}

/* ── 生产力表：紧凑行 + 列宽按内容分配 ── */
html.refined-prun [class*='Site__workforces___'] table {
  width: 100%;
  font-size: 11px;
  table-layout: fixed;
}

html.refined-prun [class*='Site__workforces___'] th,
html.refined-prun [class*='Site__workforces___'] td {
  padding: 0 3px;
  height: 15px;
  line-height: 1.2;
}

/* 等级 / 所需 / 当前 / 容量 / 满意度：原来五列均分，容量与满意度白占太多 */
html.refined-prun [class*='Site__workforces___'] th:nth-child(1),
html.refined-prun [class*='Site__workforces___'] td:nth-child(1) {
  width: 20%;
}

html.refined-prun [class*='Site__workforces___'] th:nth-child(2),
html.refined-prun [class*='Site__workforces___'] td:nth-child(2) {
  width: 16%;
}

html.refined-prun [class*='Site__workforces___'] th:nth-child(3),
html.refined-prun [class*='Site__workforces___'] td:nth-child(3) {
  width: 24%;
}

html.refined-prun [class*='Site__workforces___'] th:nth-child(4),
html.refined-prun [class*='Site__workforces___'] td:nth-child(4) {
  width: 16%;
}

html.refined-prun [class*='Site__workforces___'] th:nth-child(5),
html.refined-prun [class*='Site__workforces___'] td:nth-child(5) {
  width: 24%;
}

/* ── ⓘ 的气泡改向右展开 ──
   原生是 [data-tooltip-position='bottom']::before { top: 100% }：压缩后内容区只有约
   145px，向下弹被窗口底边裁、向上弹又被窗口顶边裁（实测两种都截断）。改成从 ⓘ 右侧
   水平展开，气泡顶端与 ⓘ 对齐，整段落在窗口内的空白区域里。箭头一并去掉，免得
   三角指向上方却出现在侧面。 */
html.refined-prun [class*='Site__workforces___'] [data-tooltip-position='bottom']::before {
  top: 0;
  left: 100%;
  transform: none;
  margin-top: 0;
  margin-bottom: 0;
  margin-left: 8px;
}

html.refined-prun [class*='Site__workforces___'] [data-tooltip-position='bottom']::after {
  display: none;
}

/* ── 满意度只留百分比：进度条去掉 ── */
html.refined-prun [class*='Site__workforces___'] progress {
  display: none;
}

/* ── 建筑图标：34px → 26px（长宽一起收），数量徽标同步缩小 ── */
html.refined-prun [class*='rp-BuildingCountSection__list'] {
  padding: 1px;
  gap: 3px;
}

html.refined-prun [class*='rp-BuildingCountSection__list'] > div {
  width: 30px;
  height: 30px;
  font-size: 8px;
}

html.refined-prun [class*='rp-BuildingCountSection__list'] [class*='BuildingIcon__ticker'] {
  font-size: 8px;
  letter-spacing: -0.2px;
}

html.refined-prun [class*='rp-BuildingCountSection__list'] [class*='MaterialIcon__indicator'] {
  font-size: 7.5px;
  line-height: 1;
}

/* ── 两列：左「生产力概览」，右「建筑」 ── */
html.refined-prun ${CONTAINER} {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  grid-template-areas:
    'ab  ab'
    'ovh ovh'
    'ovi ovi'
    'wfh bdh'
    'wf  bd';
  grid-auto-rows: min-content;
  align-content: start;
  align-items: start;
  column-gap: 12px;
  row-gap: 2px;
}

html.refined-prun ${CONTAINER} > * {
  min-height: 0;
}

html.refined-prun ${CONTAINER} > [class*='ActionBar__container'] {
  grid-area: ab;
}

html.refined-prun ${CONTAINER} > [class*='Site__infoHeader'] {
  grid-area: ovh;
}

html.refined-prun ${CONTAINER} > [class*='Site__info___'] {
  grid-area: ovi;
}

html.refined-prun ${CONTAINER} > [class*='Site__workforcesHeader'] {
  grid-area: wfh;
}

html.refined-prun ${CONTAINER} > [class*='Site__workforces___'] {
  grid-area: wf;
}

/* 「建筑」标题也带 Site__header___，而「生产力概览」「概览」标题同时带这个类，
   不排除的话它们会被一起塞进 bdh，两个标题叠在一起（实测显示成「建筑力概览」）。 */
html.refined-prun ${CONTAINER} > [class*='Site__header___']:not([class*='Site__workforcesHeader']):not([class*='Site__infoHeader']) {
  grid-area: bdh;
}

html.refined-prun ${CONTAINER} > [class*='rp-BuildingCountSection__list'] {
  grid-area: bd;
}

/* ── 窄内容退回上下堆叠（原生内容宽度不跟随视口，容器查询查不到自己，只能走 JS） ── */
html.refined-prun ${CONTAINER}[${NARROW_ATTR}] {
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas:
    'ab'
    'ovh'
    'ovi'
    'wfh'
    'wf'
    'bdh'
    'bd';
}
`;

/**
 * 列头「当前生产力」→「当前」。用改文本而不是伪元素：伪元素会把同级的 ⓘ 挤到下一行
 * （实测 th 是 table-cell，::before 与 inline-flex 兄弟之间会换行）。
 * React 重绘会写回原文，所以用 MutationObserver 兜住。
 */
function renameProductivityHeader(container: Element) {
  const cell = container.querySelector("[class*='Site__workforces___'] th:nth-child(3)");
  if (cell === null) {
    return;
  }
  // 「当前生产力」是裸文本节点（ⓘ 才是 span），按元素找会选到 ⓘ，必须走文本节点。
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.textContent?.trim() === '当前生产力') {
      node.textContent = '当前';
      return;
    }
  }
}

function markNarrow(container: Element) {
  // grid 容器的外部宽度由父级决定，改列数不会反过来改变这个值，量出来是稳定的。
  container.toggleAttribute(
    NARROW_ATTR,
    container.clientWidth > 0 && container.clientWidth < NARROW_MAX_WIDTH,
  );
}

function onTileReady(tile: PrunTile) {
  subscribe($$(tile.anchor, C.Site.container), container => {
    markNarrow(container);
    renameProductivityHeader(container);
    const resizeObserver = new ResizeObserver(() => markNarrow(container));
    resizeObserver.observe(container);
    // 改完文本会再触发一次 mutation，靠「原文才改」的判断收敛，不会死循环。
    const mutationObserver = new MutationObserver(() => renameProductivityHeader(container));
    mutationObserver.observe(container, { childList: true, subtree: true, characterData: true });
  });
}

function init() {
  if (document.getElementById(STYLE_ID) === null) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  // 内容压到约 165px：默认高度同步下调 96px（300 → 204），开窗不再是一屏空白。
  increaseDefaultBufferSize('BS', { height: -96 });
  tiles.observe('BS', onTileReady);
}

features.add(
  import.meta.url,
  init,
  'BS：压缩基地信息页（标题内联、生产力与建筑并排、图标缩小），默认窗口高度同步下调。',
);
