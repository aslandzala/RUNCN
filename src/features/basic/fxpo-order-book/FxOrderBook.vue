<script setup lang="ts">
import { fxobStore } from '@src/infrastructure/prun-api/data/fxob';
import { isEmpty } from 'ts-extras';
import FxOrderRow from './FxOrderRow.vue';

// 外汇下单窗（FXPO）内嵌的紧凑交易面板：数量/价格自己填，点「买入」或「卖出」直接提交，
// 不再有方向页签要切。提交走原生表单（切方向 → 填手数/限价 → 点发布），所以买卖都只是
// 普通限价单：能立即撮合就成交，撮合不了就成为挂在盘口上的挂单。
//
// 方向语义：卖单（sellingOrders，别人卖基准货币）→ 点它相当于买入；买单反之。
// 点行只把「手数 / 价格」抄进上面的输入框，真正下单的方向由按钮决定。
const { ticker, onTrade } = defineProps<{
  ticker?: string;
  onTrade: (side: Side, lots: number, price: string) => Promise<void>;
}>();

type Side = 'buy' | 'sell';

const book = computed(() => fxobStore.getByTicker(ticker));

/** 一手 = lotSize 个基准货币单位，FXPO 的「手数」输入框就是按这个换算的。 */
const lotSize = computed(() => book.value?.lotSize.amount ?? 1);
const decimals = computed(() => book.value?.pair.decimals ?? 4);

// 自己排序而不是信 API 顺序：卖单按价格升序（最优最低价在前）再反转，让最优卖价紧贴
// 价差行，与原生 FXOB 的排布一致；买单按价格降序（最优最高价在前）。
const offers = computed(() =>
  [...(book.value?.sellingOrders ?? [])].sort((a, b) => a.limit.rate - b.limit.rate).reverse(),
);
const requests = computed(() =>
  [...(book.value?.buyingOrders ?? [])].sort((a, b) => b.limit.rate - a.limit.rate),
);

const spread = computed(() => {
  const ask = book.value?.ask?.rate;
  const bid = book.value?.bid?.rate;
  if (ask === undefined || bid === undefined) {
    return '--';
  }
  return (ask - bid).toFixed(decimals.value);
});

/** 价格列的单位：报价货币代码（如 AIC）。注意 pair.quote 是完整 Currency 对象，
 *  与挂单里 CurrencyAmount.currency（裸字符串）的类型不同。 */
const quoteCurrency = computed(() => book.value?.pair.quote.code ?? '');

const lots = ref('');
const price = ref('');
const busy = ref(false);

/** 点挂单行：把该行的手数与价格抄进输入框（不提交）。 */
function pickRow(_side: Side, rowLots: number, rowPrice: string) {
  lots.value = String(rowLots);
  price.value = rowPrice;
}

async function trade(side: Side) {
  if (busy.value) {
    return;
  }
  const lotsValue = Math.floor(Number(lots.value));
  const parsedPrice = Number(price.value);
  if (
    !Number.isFinite(lotsValue) ||
    lotsValue <= 0 ||
    !Number.isFinite(parsedPrice) ||
    parsedPrice <= 0
  ) {
    return;
  }
  // 价格按该货币对的小数位规范化：原生输入框按 decimals 显示，比对与提交都要一致。
  const normalizedPrice = parsedPrice.toFixed(decimals.value);
  busy.value = true;
  try {
    await onTrade(side, lotsValue, normalizedPrice);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div :class="$style.container" data-rp-fxpo-book>
    <div :class="$style.orderForm">
      <label :class="$style.field">
        <span>手数</span>
        <input v-model="lots" inputmode="numeric" :class="$style.input" />
      </label>
      <label :class="$style.field">
        <span>价格</span>
        <input v-model="price" inputmode="decimal" :class="$style.input" />
      </label>
      <div :class="$style.actions">
        <button type="button" :class="$style.buy" :disabled="busy" @click="trade('buy')"
          >买入</button
        >
        <button type="button" :class="$style.sell" :disabled="busy" @click="trade('sell')">
          卖出
        </button>
      </div>
    </div>
    <div :class="$style.scroll">
      <table>
        <thead>
          <tr>
            <th>手数</th>
            <th>价格 {{ quoteCurrency }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isEmpty(offers)">
            <td :class="C.ForExOrderBook.empty" colSpan="2">暂无卖单</td>
          </tr>
          <template v-else>
            <FxOrderRow
              v-for="order in offers"
              :key="order.id"
              :order="order"
              side="buy"
              :lot-size="lotSize"
              :decimals="decimals"
              :on-pick="pickRow" />
          </template>
        </tbody>
        <tbody>
          <tr>
            <td colSpan="2" :class="[C.ForExOrderBook.spread, $style.spread]">
              差价：<span :style="{ color: '#eee' }">{{ spread }}</span>
            </td>
          </tr>
        </tbody>
        <tbody>
          <tr v-if="isEmpty(requests)">
            <td :class="C.ForExOrderBook.empty" colSpan="2">暂无买单</td>
          </tr>
          <template v-else>
            <FxOrderRow
              v-for="order in requests"
              :key="order.id"
              :order="order"
              side="sell"
              :lot-size="lotSize"
              :decimals="decimals"
              :on-pick="pickRow" />
          </template>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style module>
.container {
  width: 172px;
  flex: 0 0 172px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  /* 窄窗下窗口只留得出这么多：字号与内边距收一点，五位数手数 + 四位价才不会溢出。 */
  font-size: 11px;
}

.orderForm {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 3px;
  border-bottom: 1px solid var(--rp-skin-border, rgba(128, 128, 128, 0.35));
  margin-bottom: 2px;
}

.field {
  display: flex;
  align-items: center;
  gap: 4px;
}

.field > span {
  flex: 0 0 26px;
  opacity: 0.75;
}

.input {
  flex: 1 1 auto;
  min-width: 0;
  height: 18px;
  padding: 0 4px;
  font: inherit;
  color: inherit;
  background: var(--rp-skin-input-bg, rgba(0, 0, 0, 0.18));
  border: 1px solid var(--rp-skin-border, rgba(128, 128, 128, 0.45));
  border-radius: 3px;
}

.actions {
  display: flex;
  gap: 3px;
  margin-top: 1px;
}

.buy,
.sell {
  flex: 1 1 0;
  height: 20px;
  padding: 0;
  font: inherit;
  font-weight: 600;
  color: inherit;
  border: 1px solid var(--rp-skin-border, rgba(128, 128, 128, 0.45));
  border-radius: 3px;
  background: transparent;
  cursor: pointer;
}

.buy:disabled,
.sell:disabled {
  opacity: 0.5;
  cursor: default;
}

/* 买入红 / 卖出绿（国内涨跌约定）。用 inset 阴影着色：主题引擎会重写样式表里的
   background / border 颜色，阴影不在它的接管范围内，浅色主题下也不会被洗白。 */
.buy {
  box-shadow: inset 0 0 0 9999px rgba(198, 70, 70, 0.22);
}

.sell {
  box-shadow: inset 0 0 0 9999px rgba(58, 138, 96, 0.22);
}

.scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: none;
}

.scroll table {
  width: 100%;
}

.scroll th,
.scroll td {
  padding: 1px 2px;
}

.spread {
  text-align: center;
  white-space: nowrap;
}
</style>
