import FxOrderBook from './FxOrderBook.vue';
import { changeInputValue } from '@src/utils/dom';
import { increaseDefaultBufferSize } from '@src/infrastructure/prun-ui/buffer-sizes';

type Side = 'buy' | 'sell';

// FXPO 原生是「买入基准货币 / 卖出基准货币」两个页签，方向是页签状态而不是字段，
// 两种方向的限价字段也不同（买入是价格上限、卖出是价格下限）。
//
// 本功能做两件事：
//   1. 右侧插入盘口（含交易方、买卖一、价差、24h 与挂单深度），点挂单行把值写进左侧输入框；
//   2. 把左下角「发布订单」那一行的原生单方向按钮换成一枚「买入」+ 一枚「卖出」，
//      直接读左侧已填的手数与限价下单——左侧的数量/总价/费用由游戏自己算，天然联动。
// 原生页签条隐藏，方向完全由这两枚按钮决定。字段由 tagger.ts 打好的 rp-fxpo-* 类定位。
const LOTS_INPUT = '.rp-fxpo-lots-field input';
const LIMIT_INPUT: Readonly<Record<Side, string>> = {
  buy: '.rp-fxpo-maximum-price-field input',
  sell: '.rp-fxpo-minimum-price-field input',
};
const TAB_PREFIX: Readonly<Record<Side, string>> = { buy: '买入', sell: '卖出' };
const TRADE_BUTTON_ATTR = 'data-rp-fxpo-trade';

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

/** 读当前原生页签的方向。 */
function currentSide(anchor: Element): Side {
  return isActive(findTab(anchor, 'sell')) ? 'sell' : 'buy';
}

/** 发布订单按钮（原生表单最后一行）。 */
function findSubmit(anchor: Element): HTMLButtonElement | undefined {
  const command = anchor.querySelector<HTMLElement>('form [class*="forms__cmd"]');
  // 排除我们自己插进去的两枚按钮。
  const buttons = [...(command?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
  return buttons.find(x => x.getAttribute(TRADE_BUTTON_ATTR) === null);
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

/** 把挂单行的价格（可选手数）写进原生表单，游戏会自己算出数量 / 总价 / 费用。 */
async function fillNative(anchor: Element, side: Side, price: string, lots?: number) {
  await switchDirection(anchor, side);
  const limitInput = await waitFor(() => findInput(anchor, LIMIT_INPUT[side]), 400);
  if (!limitInput) {
    return;
  }
  // 点价格列只写价格，保留玩家已填的手数；点手数列才连数量一起写。
  if (lots !== undefined) {
    const lotsInput = await waitFor(() => findInput(anchor, LOTS_INPUT), 400);
    if (!lotsInput) {
      return;
    }
    changeInputValue(lotsInput, String(lots));
  }
  changeInputValue(limitInput, price);
}

async function submitOrder(anchor: Element, side: Side) {
  // 读左侧已填的值：手数是两个方向共用的，限价取当前方向那个框。
  const current = currentSide(anchor);
  const lots = findInput(anchor, LOTS_INPUT)?.value.trim() ?? '';
  const price = findInput(anchor, LIMIT_INPUT[current])?.value.trim() ?? '';
  if (lots === '' || price === '') {
    return;
  }
  await switchDirection(anchor, side);
  // 切方向会重建表单，新表单的手数/限价是空的，得按读到的值重写一遍。
  // 写入后回读校验：表单可能在写入与 React 重渲染之间被替换，最多重试 4 次；
  // 校验不过就不提交，宁可什么都不做也不能把错的价量发出去。
  for (let attempt = 0; attempt < 4; attempt++) {
    const lotsInput = await waitFor(() => findInput(anchor, LOTS_INPUT), 400);
    const limitInput = await waitFor(() => findInput(anchor, LIMIT_INPUT[side]), 400);
    if (!lotsInput || !limitInput) {
      return;
    }
    changeInputValue(lotsInput, lots);
    changeInputValue(limitInput, price);
    await delay(80);
    if (lotsInput.value === lots && limitInput.value === price) {
      findSubmit(anchor)?.click();
      return;
    }
  }
}

/**
 * 在「发布订单」那一行挂上买入 / 卖出两枚按钮，并隐藏原生那枚只会按当前页签下单的按钮。
 * React 重建表单时会被一起清掉，由 mutationObserver 重新挂。
 */
function mountTradeButtons(anchor: Element, form: Element) {
  const command = form.querySelector<HTMLElement>('[class*="forms__cmd"]');
  const native = findSubmit(anchor);
  if (!command || !native) {
    return;
  }
  // 原生按钮文案随页签变（买入/卖出），这里一律藏起来，避免出现第三个方向按钮。
  native.style.display = 'none';
  if (command.querySelector(`[${TRADE_BUTTON_ATTR}]`) !== null) {
    return;
  }
  for (const side of ['buy', 'sell'] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = side === 'buy' ? '买入' : '卖出';
    button.setAttribute(TRADE_BUTTON_ATTR, side);
    // 复用原生按钮的类名拿到一致的字号、内边距与圆角，再补一层色块。
    button.className = native.className;
    button.style.marginLeft = '4px';
    // 色块用接近不透明的 inset 阴影：原生按钮自带主题主色底，半透明色压不住，
    // 深色主题下会变成两块深蓝，看不出买还是卖。
    button.style.boxShadow =
      side === 'buy'
        ? 'inset 0 0 0 9999px rgba(178, 56, 56, 0.92)'
        : 'inset 0 0 0 9999px rgba(40, 118, 78, 0.92)';
    button.addEventListener('click', () => {
      void enqueue(() => submitOrder(anchor, side));
    });
    command.appendChild(button);
  }
}

function onTileReady(tile: PrunTile) {
  // 只处理带货币对的窗口（`FXPO NCC/AIC`）；不带参数的是历史订单列表。
  if (!tile.parameter?.includes('/')) {
    return;
  }
  const anchor = tile.anchor;
  let scheduled = false;

  const ensure = () => {
    const form = anchor.querySelector<HTMLElement>(`.${C.ForExPlaceOrderForm.form}`);
    const parent = form?.parentElement;
    if (!form || !parent) {
      return;
    }
    if (parent.querySelector('[data-rp-fxpo-book]') === null) {
      parent.style.display = 'flex';
      parent.style.alignItems = 'flex-start';
      form.style.flex = '1 1 auto';
      // 不设 min-width: 0 的话，表单内容宽度会把 flex 撑开，右边的盘口被窗口边缘裁掉。
      form.style.minWidth = '0';
      createFragmentApp(FxOrderBook, {
        ticker: tile.parameter,
        onPick: (side, price, lots) => void enqueue(() => fillNative(anchor, side, price, lots)),
      }).appendTo(parent);
    }
    // 原生页签条隐藏：方向只由买入/卖出两枚按钮决定（节点保留，程序化点击仍有效）。
    const tabBar = anchor.querySelector<HTMLElement>('[class*="Tabs__tabs"]');
    if (tabBar) {
      tabBar.style.display = 'none';
    }
    mountTradeButtons(anchor, form);
  };

  const scheduleEnsure = () => {
    if (scheduled) {
      return;
    }
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      ensure();
    });
  };

  subscribe($$(anchor, C.ForExPlaceOrderForm.form), () => scheduleEnsure());
  // 切换方向时 React 会重建表单与命令行，把盘口/按钮补回来。
  const observer = new MutationObserver(scheduleEnsure);
  observer.observe(anchor, { childList: true, subtree: true });
}

function init() {
  // 表单 + 216px 盘口：原来 450 的表单宽度不够两者并排。
  increaseDefaultBufferSize('FXPO', { width: 220 });
  tiles.observe('FXPO', onTileReady);
}

features.add(
  import.meta.url,
  init,
  'FXPO：内嵌外汇盘口（含交易方、买卖一、价差、24h 与深度），并在发布订单一行提供买入/卖出按钮。',
);
