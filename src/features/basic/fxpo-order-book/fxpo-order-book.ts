import FxOrderBook from './FxOrderBook.vue';
import { changeInputValue } from '@src/utils/dom';
import { increaseDefaultBufferSize } from '@src/infrastructure/prun-ui/buffer-sizes';

type Side = 'buy' | 'sell';

// FXPO 原生是「买入基准货币 / 卖出基准货币」两个页签，方向是页签状态而不是字段，
// 两种方向的限价字段也不同（买入是价格上限、卖出是价格下限）。页签条被隐藏，方向改由
// 订单簿面板上的「买入 / 卖出」按钮决定：点按钮时静默切页签、写手数与限价，再点原生
// 发布订单。字段由 tagger.ts 打好的 rp-fxpo-* 类定位。
const LOTS_INPUT = '.rp-fxpo-lots-field input';
const LIMIT_INPUT: Readonly<Record<Side, string>> = {
  buy: '.rp-fxpo-maximum-price-field input',
  sell: '.rp-fxpo-minimum-price-field input',
};
const TAB_PREFIX: Readonly<Record<Side, string>> = { buy: '买入', sell: '卖出' };

// 切换方向会让 React 重建整个表单，写字段与点提交必须串行：否则填充会落到已被丢弃的
// 输入节点上（值看着写进去了，重渲染后又是空）。同一窗口的连续点击排队执行。
let queue: Promise<void> = Promise.resolve();

function enqueue(task: () => Promise<void>) {
  queue = queue.then(task).catch(() => undefined);
  return queue;
}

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

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** 查元素。找不到时返回 undefined，方便 waitFor 判断「还没就绪」。 */
function findInput(root: Element, selector: string): HTMLInputElement | undefined {
  return root.querySelector<HTMLInputElement>(selector) ?? undefined;
}

/** 发布订单按钮（原生表单最后一行）。 */
function findSubmit(anchor: Element): HTMLButtonElement | undefined {
  const command = anchor.querySelector<HTMLElement>('form [class*="forms__cmd"]');
  return command?.querySelector<HTMLButtonElement>('button') ?? undefined;
}

/** 把原生页签切到指定方向，并等表单重建到新方向。 */
async function switchDirection(anchor: Element, side: Side) {
  if (isActive(findTab(anchor, side))) {
    return;
  }
  findTab(anchor, side)?.click();
  await waitFor(() => (isActive(findTab(anchor, side)) ? true : undefined));
  // 页签先亮、表单后换：等目标方向的限价字段真的出现，避免往旧表单里写。
  await waitFor(() => findInput(anchor, LIMIT_INPUT[side]));
}

async function submitOrder(anchor: Element, side: Side, lots: number, price: string) {
  await switchDirection(anchor, side);
  const lotsValue = String(lots);
  // 写入后回读校验：表单可能在本轮写入与 React 重渲染之间被替换，最多重试 4 次。
  // 校验不过就不要提交，宁可什么都不做也不能把错的价量发出去。
  for (let attempt = 0; attempt < 4; attempt++) {
    const lotsInput = await waitFor(() => findInput(anchor, LOTS_INPUT), 400);
    const limitInput = await waitFor(() => findInput(anchor, LIMIT_INPUT[side]), 400);
    if (!lotsInput || !limitInput) {
      return;
    }
    changeInputValue(lotsInput, lotsValue);
    changeInputValue(limitInput, price);
    await delay(80);
    if (lotsInput.value === lotsValue && limitInput.value === price) {
      findSubmit(anchor)?.click();
      return;
    }
  }
}

function onTileReady(tile: PrunTile) {
  // 只处理带货币对的窗口（`FXPO NCC/AIC`）；不带参数的是历史订单列表。
  if (!tile.parameter?.includes('/')) {
    return;
  }
  subscribe($$(tile.anchor, C.ForExPlaceOrderForm.form), form => {
    const parent = form.parentElement;
    // 切换买入/卖出页签时 React 可能重建 form，重复注入会出现两个交易面板。
    if (!parent || parent.querySelector('[data-rp-fxpo-book]')) {
      return;
    }
    parent.style.display = 'flex';
    parent.style.alignItems = 'flex-start';
    form.style.flex = '1 1 auto';
    // 不设 min-width: 0 的话，表单内容宽度会把 flex 撑开，右边的面板被窗口边缘裁掉
    // （438px 的窄窗实测：价格列与价差行被切）。让表单先缩，面板保持可读宽度。
    form.style.minWidth = '0';
    // 原生页签条隐藏：方向改由面板上的买入/卖出按钮决定。页签节点仍保留，
    // 程序化点击依然有效，只是界面上不再出现两套方向控件。
    const tabBar = tile.anchor.querySelector<HTMLElement>('[class*="Tabs__tabs"]');
    if (tabBar) {
      tabBar.style.display = 'none';
    }
    createFragmentApp(FxOrderBook, {
      ticker: tile.parameter,
      onTrade: (side, lots, price) => enqueue(() => submitOrder(tile.anchor, side, lots, price)),
    }).appendTo(parent);
  });
}

function init() {
  // 表单 + 172px 交易面板：原来 450 的表单宽度不够两者并排。
  increaseDefaultBufferSize('FXPO', { width: 180 });
  tiles.observe('FXPO', onTileReady);
}

features.add(
  import.meta.url,
  init,
  'FXPO：内嵌外汇订单簿，填好手数与价格后直接点买入/卖出下单（吃不到就是挂单）。',
);
