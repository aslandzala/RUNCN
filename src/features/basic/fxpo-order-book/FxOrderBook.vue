<script setup lang="ts">
import { fxobStore } from '@src/infrastructure/prun-api/data/fxob';
import { isEmpty } from 'ts-extras';
import FxOrderRow from './FxOrderRow.vue';

// 外汇下单窗（FXPO）内嵌的紧凑订单簿。方向语义与商品交易所不同，必须显式区分：
//   卖方挂单（sellingOrders，别人卖基准货币）→ 点它 = 我买入基准货币，填「价格上限」
//   买方挂单（buyingOrders，别人买基准货币）→ 点它 = 我卖出基准货币，填「价格下限」
// 所以点击回调要带上 side，由 fxpo-order-book.ts 负责切页签、写对应字段。
const { ticker, onPick } = defineProps<{
  ticker?: string;
  onPick: (side: 'buy' | 'sell', lots: number, price: string) => void;
}>();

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
</script>

<template>
  <div :class="$style.container" data-rp-fxpo-book>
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
            :on-pick="onPick" />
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
            :on-pick="onPick" />
        </template>
      </tbody>
    </table>
  </div>
</template>

<style module>
.container {
  width: 150px;
  flex: 0 0 150px;
  overflow-y: auto;
  scrollbar-width: none;
  /* 窄窗（438px）下窗口只留得出这么多：字号与内边距收一点，五位数手数 + 四位价
     才不会把价格列挤到窗口外。 */
  font-size: 11px;
}

.container table {
  width: 100%;
}

.container th,
.container td {
  padding: 1px 2px;
}

.spread {
  text-align: center;
  white-space: nowrap;
}
</style>
