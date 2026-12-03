<script setup lang="ts">
import { isEmpty } from 'ts-extras';
import { onBeforeUnmount, onMounted, ref } from 'vue';

// 原生 FX 是「基准 × 报价」矩阵：表头两行、空格多，看不出某一行代表哪个货币对。
// 这里换成一行一个货币对的列表（方案 A）：左侧货币对、右侧汇率（直接取原生矩阵那个数字，
// 不区分买一卖一），点行打开该货币对的 FXPO 下单窗——与原生「点数字进交易」等价。
//
// 同一组货币只占一行（NCC/AIC 与 AIC/NCC 视为同一组，方向相反）；ECD 相关整体排除。
const EXCLUDED_CURRENCY = 'ECD';

const { table, onOpen } = defineProps<{
  table: HTMLElement;
  onOpen: (pair: string) => void;
}>();

interface Row {
  ticker: string;
  base: string;
  quote: string;
  /** 原生矩阵里的原始文本，不做二次格式化，保证和原生显示一致。 */
  rate: string;
}

const rows = ref<Row[]>([]);
let observer: MutationObserver | undefined;
let timer: number | undefined;

function parseMatrix(element: HTMLElement): Row[] {
  const headers = [...element.querySelectorAll('thead tr:last-child th')]
    .slice(1)
    .map(th => (th.textContent ?? '').trim());
  const groups = new Map<string, Row>();
  for (const tr of element.querySelectorAll('tbody tr')) {
    const base = (tr.querySelector('th')?.textContent ?? '').trim();
    if (base === '') {
      continue;
    }
    [...tr.children].slice(1).forEach((cell, index) => {
      const quote = headers[index];
      if (quote === undefined || cell.classList.contains(C.ForeignExchangePanel.noPair)) {
        return;
      }
      const rate = (cell.textContent ?? '').trim();
      if (rate === '') {
        return;
      }
      if (base === quote || base === EXCLUDED_CURRENCY || quote === EXCLUDED_CURRENCY) {
        return;
      }
      const key = [base, quote].sort().join('/');
      if (groups.has(key)) {
        return;
      }
      groups.set(key, { ticker: `${base}/${quote}`, base, quote, rate });
    });
  }
  return [...groups.values()].sort((a, b) => {
    const byBase = a.base.localeCompare(b.base);
    return byBase !== 0 ? byBase : a.quote.localeCompare(b.quote);
  });
}

function scheduleParse() {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    rows.value = parseMatrix(table);
  }, 80);
}

onMounted(() => {
  scheduleParse();
  observer = new MutationObserver(scheduleParse);
  observer.observe(table, { childList: true, subtree: true, characterData: true });
});

onBeforeUnmount(() => {
  observer?.disconnect();
  window.clearTimeout(timer);
});
</script>

<template>
  <div :class="$style.panel" data-rp-fx-market>
    <div :class="$style.header">
      <span :class="$style.title">汇率</span>
      <span :class="$style.count">{{ rows.length }} 组货币</span>
      <span :class="$style.spacer"></span>
      <span :class="$style.hint">点行进入下单</span>
    </div>
    <div :class="$style.scroll">
      <table>
        <thead>
          <tr>
            <th :class="$style.pairHeader">货币对</th>
            <th>汇率</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isEmpty(rows)">
            <td :class="$style.empty" colSpan="2">暂无汇率数据</td>
          </tr>
          <tr
            v-for="row in rows"
            v-else
            :key="row.ticker"
            :class="$style.row"
            :title="`打开 FXPO ${row.ticker}`"
            @click="onOpen(row.ticker)">
            <td :class="$style.pair">
              {{ row.base }}<span :class="$style.slash">/</span>{{ row.quote }}
            </td>
            <td :class="$style.number">{{ row.rate }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style module>
.panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  padding: 2px 4px 0;
  font-size: 11px;
}

.header {
  flex: 0 0 auto;
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding-bottom: 3px;
}

.title {
  font-weight: 600;
}

.count,
.hint {
  opacity: 0.55;
  font-size: 10px;
}

.spacer {
  flex: 1 1 auto;
}

.scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: none;
}

.scroll table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

.scroll th {
  padding: 1px 4px 3px;
  font-size: 10px;
  font-weight: 400;
  text-align: right;
  opacity: 0.55;
  border-bottom: 1px solid rgba(128, 128, 128, 0.22);
}

.pairHeader {
  text-align: left;
}

.scroll td {
  padding: 2px 4px;
}

.row {
  cursor: pointer;
}

/* 悬停高亮用 inset 阴影：主题引擎会重写样式表里的 background-color，阴影不在接管范围。 */
.row:hover > td {
  box-shadow: inset 0 0 0 9999px rgba(90, 169, 230, 0.14);
}

.number {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.pair {
  font-weight: 500;
  white-space: nowrap;
}

.slash {
  opacity: 0.5;
  padding: 0 1px;
}

.empty {
  text-align: center;
  opacity: 0.5;
  padding: 8px 0;
}
</style>
