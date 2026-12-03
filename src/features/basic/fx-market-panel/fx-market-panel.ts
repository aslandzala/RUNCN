import FxMarketPanel from './FxMarketPanel.vue';
import { showBuffer } from '@src/infrastructure/prun-ui/buffers';

// 把原生 FX 的「基准 × 报价」矩阵换成一行一个货币对的盘口列表（方案 A）。
// 原生那种点单元格进 FXPO 的行为用「点行」保留：行里带着该货币对的 ticker。
//
// 矩阵是 React 渲染的，汇率刷新时可能整块重建，所以用 MutationObserver 兜住重新注入；
// 原生表格本身隐藏起来（节点保留，不影响它的数据流）。
const PANEL_ATTR = 'data-rp-fx-market';

function onTileReady(tile: PrunTile) {
  const anchor = tile.anchor;
  let scheduled = false;

  const ensure = () => {
    const table = anchor.querySelector<HTMLElement>(`.${C.ForeignExchangePanel.table}`);
    const parent = table?.parentElement;
    if (!table || !parent) {
      return;
    }
    if (parent.querySelector(`[${PANEL_ATTR}]`) === null) {
      table.style.display = 'none';
      parent.style.display = 'flex';
      parent.style.flexDirection = 'column';
      parent.style.minHeight = '0';
      createFragmentApp(FxMarketPanel, {
        table,
        onOpen: (pair: string) => void showBuffer(`FXPO ${pair}`),
      }).appendTo(parent);
    }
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

  subscribe($$(anchor, C.ForeignExchangePanel.table), () => scheduleEnsure());
  const observer = new MutationObserver(scheduleEnsure);
  observer.observe(anchor, { childList: true, subtree: true });
}

function init() {
  tiles.observe('FX', onTileReady);
}

features.add(
  import.meta.url,
  init,
  'FX：汇率矩阵改成盘口列表（买一/卖一/价差/24h），点行直接进该货币对下单窗。',
);
