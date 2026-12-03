import FxOrderBook from './FxOrderBook.vue';
import { changeInputValue } from '@src/utils/dom';
import { increaseDefaultBufferSize } from '@src/infrastructure/prun-ui/buffer-sizes';

type Side = 'buy' | 'sell';

// FXPO 原生是「买入基准货币 / 卖出基准货币」两个页签，方向不是字段而是页签状态，
// 而且两种方向的限价字段不同（买入是价格上限、卖出是价格下限）。所以点击订单簿时
// 必须先对齐页签，再写对应字段。字段由 tagger.ts 打好的 rp-fxpo-* 类定位。
const LOTS_INPUT = '.rp-fxpo-lots-field input';
const LIMIT_INPUT: Readonly<Record<Side, string>> = {
  buy: '.rp-fxpo-maximum-price-field input',
  sell: '.rp-fxpo-minimum-price-field input',
};
const TAB_PREFIX: Readonly<Record<Side, string>> = { buy: '买入', sell: '卖出' };

function findTab(anchor: Element, side: Side): HTMLElement | undefined {
  const prefix = TAB_PREFIX[side];
  // 注意：本项目的 _$ / _$$ 只吃类名或标签名（内部走 getElementsByClassName），
  // 复合 CSS 选择器会静默返回空，这里直接用原生 querySelectorAll。
  const tabs = [...anchor.querySelectorAll<HTMLElement>('a[class*="Tabs__tab"]')];
  return tabs.find(x => (x.textContent ?? '').trim().startsWith(prefix));
}

function isActive(tab: HTMLElement | undefined) {
  return tab?.className.includes('Tabs__tabActive') ?? false;
}

/** 轮询等待条件成立（切换页签后 React 会重建表单节点，旧引用会失效）。 */
async function waitFor<T>(probe: () => T | undefined, timeoutMs = 1500): Promise<T | undefined> {
  const started = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() - started > timeoutMs) {
      return undefined;
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
}

/** 查元素。找不到时返回 undefined，方便 waitFor 判断「还没就绪」。 */
function findInput(root: Element, selector: string): HTMLInputElement | undefined {
  return root.querySelector<HTMLInputElement>(selector) ?? undefined;
}

async function placeQuickOrder(anchor: Element, side: Side, lots: number, price: string) {
  if (!isActive(findTab(anchor, side))) {
    findTab(anchor, side)?.click();
    await waitFor(() => (isActive(findTab(anchor, side)) ? true : undefined));
  }
  const lotsInput = await waitFor(() => findInput(anchor, LOTS_INPUT));
  const limitInput = await waitFor(() => findInput(anchor, LIMIT_INPUT[side]));
  if (!lotsInput || !limitInput) {
    return;
  }
  changeInputValue(lotsInput, String(lots));
  changeInputValue(limitInput, price);
}

function onTileReady(tile: PrunTile) {
  // 只处理带货币对的窗口（`FXPO NCC/AIC`）；不带参数的是历史订单列表。
  if (!tile.parameter?.includes('/')) {
    return;
  }
  subscribe($$(tile.anchor, C.ForExPlaceOrderForm.form), form => {
    const parent = form.parentElement;
    // 切换买入/卖出页签时 React 可能重建 form，重复注入会出现两个订单簿。
    if (!parent || parent.querySelector('[data-rp-fxpo-book]')) {
      return;
    }
    parent.style.display = 'flex';
    parent.style.alignItems = 'flex-start';
    form.style.flex = '1 1 auto';
    // 不设 min-width: 0 的话，表单内容宽度会把 flex 撑开，右边的订单簿被窗口边缘裁掉
    // （438px 的窄窗实测：价格列与价差行被切）。让表单先缩，订单簿保持可读宽度。
    form.style.minWidth = '0';
    createFragmentApp(FxOrderBook, {
      ticker: tile.parameter,
      onPick: (side, lots, price) => void placeQuickOrder(tile.anchor, side, lots, price),
    }).appendTo(parent);
  });
}

function init() {
  // 表单 + 150px 订单簿：原来 450 的表单宽度不够两者并排。
  increaseDefaultBufferSize('FXPO', { width: 160 });
  tiles.observe('FXPO', onTileReady);
}

features.add(
  import.meta.url,
  init,
  'FXPO：内嵌紧凑外汇订单簿，点卖单行按「买入」、点买单行按「卖出」自动填手数与限价。',
);
