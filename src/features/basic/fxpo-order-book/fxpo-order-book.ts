import FxOrderBook from './FxOrderBook.vue';
import { changeInputValue } from '@src/utils/dom';
import { increaseDefaultBufferSize } from '@src/infrastructure/prun-ui/buffer-sizes';
import { initFxMatrixOpenOrder } from '../fx-matrix-open-order';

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

// 原生表单顺序是按「信息罗列」排的（基准货币 → 标准手 → 手数 → 数量 → 报价货币 → 当前价格
// → 限价 → 总价 → 费用 → 总计费用 → 扣费后总数 → 发布订单），下单时看着乱。
// 这里按「哪个货币对 → 填多少 → 什么价 → 付多少 → 收多少 → 提交」重排，并把纯常量行
// （标准手恒 1000、费用恒 0.1%）藏掉：
//   基准货币 → 报价货币 → 手数 → 数量 → 当前价格 → 限价 → 付出(总价/数量) → 总计费用
//   → 到手(扣费后总数) → 发布订单
// 用 CSS `order` 而不是移动 DOM：表单一改成 flex column，React 重渲染不会把顺序打回去，
// 也不会出现「节点被挪走后 React 找不到」的问题。
const ROW_ORDER: Readonly<Record<string, string>> = {
  基准货币: '1',
  报价货币: '2',
  手数: '3',
  数量: '4',
  当前价格: '5',
  价格上限: '6',
  价格下限: '6',
  总价: '7',
  总计费用: '8',
  扣费后总数: '9',
  发布订单: '10',
};

const HIDDEN_ROWS = new Set(['标准手', '费用']);

const CURRENCY_ROWS = new Set(['基准货币', '报价货币']);
const CURRENCY_CODE = /[（(]\s*([A-Z]{3})\s*[）)]/;

/** 货币行只留三字代码（「NCE Coupons（NCC）」→ NCC）。
 *  不改 React 管的文本节点：把代码写进 data 属性，由 CSS 将原文字号压成 0、
 *  再用伪元素画出代码，完整名称留在 title 里供悬停查看。 */
function markCurrencyRows(form: Element) {
  for (const row of form.children) {
    const label = (row.querySelector('label > span')?.textContent ?? '').trim();
    if (!CURRENCY_ROWS.has(label)) {
      continue;
    }
    const value = row.querySelector("[class*='StaticInput__static']");
    if (!value) {
      continue;
    }
    const full = (value.textContent ?? '').trim();
    const code = CURRENCY_CODE.exec(full)?.[1];
    if (code === undefined) {
      continue;
    }
    if (value.getAttribute('data-rp-fx-code') !== code) {
      value.setAttribute('data-rp-fx-code', code);
    }
    if (value.getAttribute('title') !== full) {
      value.setAttribute('title', full);
    }
  }
}

// 「付出 / 到手」是下单时最该一眼看到的两个数：买 → 付出总价、到手扣费后；卖 → 付出数量、到手扣费后。
const PAY_LABEL: Readonly<Record<Side, string>> = { buy: '总价', sell: '数量' };
const GET_LABEL = '扣费后总数';

function tidyForm(anchor: Element, form: Element) {
  const payLabel = PAY_LABEL[currentSide(anchor)];
  for (const row of form.children) {
    const label = (row.querySelector('label > span')?.textContent ?? '').trim();
    row.removeAttribute('data-rp-fx-pay');
    row.removeAttribute('data-rp-fx-get');
    row.removeAttribute('data-rp-fx-order');
    if (HIDDEN_ROWS.has(label)) {
      row.setAttribute('data-rp-fx-hidden', '');
      continue;
    }
    row.removeAttribute('data-rp-fx-hidden');
    const order = ROW_ORDER[label];
    if (order !== undefined) {
      row.setAttribute('data-rp-fx-order', order);
    }
    if (label === payLabel) {
      row.setAttribute('data-rp-fx-pay', '');
    } else if (label === GET_LABEL) {
      row.setAttribute('data-rp-fx-get', '');
    }
  }
  markCurrencyRows(form);
}

/**
 * 「当前价格」右侧的「设置」按钮由原生实现，实测会把当前价按 2 位小数四舍五入写进限价框
 * （1.0003 → 1.00），等于把价格改错了。这里接管这次点击：直接读「当前价格」显示的完整数字
 * 写进当前方向的限价框，并阻止原生的处理。
 */
function overrideSetPrice(anchor: Element, form: Element) {
  const row = [...form.children].find(
    r => (r.querySelector('label > span')?.textContent ?? '').trim() === '当前价格',
  );
  const button = row?.querySelector('button');
  if (!row || !button || button.dataset.rpFxSetPrice === '1') {
    return;
  }
  button.dataset.rpFxSetPrice = '1';
  button.addEventListener(
    'click',
    event => {
      event.preventDefault();
      event.stopPropagation();
      const text = (row.querySelector('[class*="FormComponent__input"]')?.textContent ?? '').trim();
      const match = text.match(/\d+(?:\.\d+)?/);
      if (!match) {
        return;
      }
      const side = currentSide(anchor);
      const input = findInput(anchor, LIMIT_INPUT[side]);
      if (input) {
        changeInputValue(input, match[0]);
      }
    },
    true,
  );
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
    // 和 CXPO 的买入/卖出完全同一套外观：CXPO 底部就是两颗原生按钮，
    // 买入用 Button.success（浅绿）、卖出用 Button.danger（浅红），外加 Button.btn 基础样式。
    // 不要复用 FXPO 原生那颗提交按钮的 primary 类——那是石板蓝，和 CXPO 不一致。
    button.className = [C.Button.btn, side === 'buy' ? C.Button.success : C.Button.danger].join(
      ' ',
    );
    // 「发布订单」行是 flex 容器，按钮直接放进去会被拉满整行高度（实测 40×32）；
    // 这里压回原生按钮的高度，并让两颗按钮均分宽度，和 CXPO 的两颗按钮（约 75×19）一致。
    button.style.height = '19px';
    button.style.padding = '0 8px';
    button.style.flex = '1 1 0';
    button.style.alignSelf = 'center';
    button.style.marginLeft = '4px';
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
      // 左栏按内容宽度（标签 + 输入框）定宽、不参与拉伸：这样输入框紧贴标签，
      // 行右侧不会留一截空白；窗口变宽时多出来的空间全给右侧盘口。
      form.style.flex = '0 1 auto';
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
    tidyForm(anchor, form);
    overrideSetPrice(anchor, form);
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

const STYLE_ID = 'rp-fxpo-amounts';

// 「付出 / 到手」两行的强化样式：给标签加前缀文案，把数字放大加粗。
// 只动字号与字重，不碰颜色——主题引擎会重写样式表里的颜色，浅色主题下容易被洗掉。
const CSS = `
/* 表单改成一列 flex：这样能用 order 重排，而不必真的移动 React 管的节点。 */
html.refined-prun form[class*='ForExPlaceOrderForm__form'] {
  display: flex;
  flex-direction: column;
}

${[...new Set(Object.values(ROW_ORDER))]
  .map(order => `html.refined-prun [data-rp-fx-order='${order}'] { order: ${order}; }`)
  .join('\n')}

html.refined-prun [data-rp-fx-hidden] {
  display: none !important;
}

/* 左侧原生列很宽（标签 140px + 输入框吃掉整行），把宽度让给右侧盘口：
   标签收窄到 96px，输入框固定 124px。输入框紧贴标签右侧，行内不留空白，
   左侧整列于是按内容宽度收窄（表单本身不再拉伸，见 fxpo-order-book.ts 的 flex 设置）。 */
html.refined-prun form[class*='ForExPlaceOrderForm__form'] > * > label {
  width: 96px !important;
  min-width: 96px !important;
}

html.refined-prun
  form[class*='ForExPlaceOrderForm__form']
  > *:not([class*='forms__cmd'])
  > [class*='FormComponent__input'] {
  flex: 0 0 124px !important;
  max-width: 124px !important;
}

/* 原生输入框内层是写死的 179px：容器收窄后它会向左溢出，压住左侧标签（这就是错位的来源）。
   这里把内层的宽度交回容器，输入框才真的按 124px 显示。 */
html.refined-prun form[class*='ForExPlaceOrderForm__form'] [class*='FormComponent__input'] > *,
html.refined-prun form[class*='ForExPlaceOrderForm__form'] [class*='FormComponent__input'] input {
  width: 100% !important;
  min-width: 0 !important;
  max-width: 100% !important;
  box-sizing: border-box;
}

/* 发布订单那一行现在是两颗买入/卖出按钮：左侧「发布订单」标签没有信息量，去掉；
   包着原生按钮的那个空壳（按钮本身已隐藏）也一并收起，好让两枚按钮均分整行宽度。
   只认 forms__cmd，否则会把「当前价格」那行带「设置」按钮的标签一起藏掉。 */
html.refined-prun form[class*='ForExPlaceOrderForm__form'] > [class*='forms__cmd'] > label {
  display: none !important;
}

html.refined-prun
  form[class*='ForExPlaceOrderForm__form']
  > [class*='forms__cmd']
  > [class*='FormComponent__input'] {
  display: none !important;
}

/* 货币行只显示三字代码：原文字号压成 0，再用伪元素画代码（完整名称在 title 里）。 */
html.refined-prun [data-rp-fx-code] {
  font-size: 0 !important;
}

html.refined-prun [data-rp-fx-code]::before {
  content: attr(data-rp-fx-code);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

html.refined-prun [data-rp-fx-pay] > label::before {
  content: '付出 ';
  font-weight: 600;
  opacity: 0.85;
}

html.refined-prun [data-rp-fx-get] > label::before {
  content: '到手 ';
  font-weight: 600;
  opacity: 0.85;
}

/* 付出 / 到手的数字放大加粗，一眼能看出换汇结果。
   只动字号与字重，不碰颜色——主题引擎会重写样式表里的颜色。 */
html.refined-prun [data-rp-fx-pay] [class*='FormComponent__input'],
html.refined-prun [data-rp-fx-get] [class*='FormComponent__input'],
html.refined-prun [data-rp-fx-pay] [class*='FormComponent__input'] *,
html.refined-prun [data-rp-fx-get] [class*='FormComponent__input'] * {
  font-size: 13px !important;
  font-weight: 600 !important;
  font-variant-numeric: tabular-nums;
}

html.refined-prun [data-rp-fx-get] {
  border-top: 1px solid rgba(128, 128, 128, 0.25);
  padding-top: 2px;
}
`;

function init() {
  if (document.getElementById(STYLE_ID) === null) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  // 表单 + 盘口：原来 450 的表单宽度不够两者并排。
  increaseDefaultBufferSize('FXPO', { width: 220 });
  tiles.observe('FXPO', onTileReady);
  // 汇率矩阵点交叉汇率直接开本货币对的 FXPO——同一条换汇动线，共用本功能开关。
  initFxMatrixOpenOrder();
}

features.add(
  import.meta.url,
  init,
  'FX：汇率矩阵隐藏 ECD 行列、点交叉汇率直接开对应 FXPO；下单窗内嵌盘口（含交易方、买卖一、价差、24h 与深度），并在发布订单一行提供买入/卖出按钮。',
);
