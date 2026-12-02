// BS 顶部的「概览」标题只是个小标题，地皮统计（已开发 / 可用 / 总计）才是那块的
// 有用内容。这里只去掉标题这一行，统计行原样保留。按 docs/contributing.md
//「移除、缩短或隐藏信息的功能放 advanced/」的要求，本功能归入高级模式
// （非 FULL 模式不加载，标题照常显示）。
//
// 用类名而不是 nth-child 定位：容器里还有上下文按钮栏等兄弟节点，序号不稳；
// 压缩布局那条规则也用命名区域，隐藏这两块不会打乱左右两列。
const STYLE_ID = 'rp-bs-hide-overview';
const CONTAINER = "[class*='Site__container___']:has(> [class*='ActionBar__container'])";

const CSS = `
html.refined-prun ${CONTAINER} > [class*='Site__infoHeader'] {
  display: none;
}
`;

function init() {
  if (document.getElementById(STYLE_ID) !== null) {
    return;
  }
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

features.add(import.meta.url, init, 'BS：隐藏「概览」标题行（地皮统计那行保留）。');
