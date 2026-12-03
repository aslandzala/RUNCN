<script setup lang="ts">
import { companyStore } from '@src/infrastructure/prun-api/data/company';
import { showBuffer } from '@src/infrastructure/prun-ui/buffers';
import link from '@src/infrastructure/prun-ui/css/link.module.css';
import { fixed0 } from '@src/utils/format';

const { order, side, lotSize, decimals, onPick } = defineProps<{
  order: PrunApi.FXBrokerOrder;
  side: 'buy' | 'sell';
  lotSize: number;
  decimals: number;
  onPick: (side: 'buy' | 'sell', lots: number, price: string) => void;
}>();

const isOwnOrder = computed(() => order.trader.id === companyStore.value?.id);

// 挂单数量可能不是整手（部分成交后会有零头），向下取整到整手：多填一手会超出这一行的
// 可成交量，宁可少一手也不越界；不足一手时按一手填，免得点上去没有任何反应。
const lots = computed(() => Math.max(1, Math.floor((order.amount.amount ?? 0) / lotSize)));
const price = computed(() => order.limit.rate.toFixed(decimals));
const hint = computed(() => `${fixed0(order.amount.amount ?? 0)} ${order.amount.currency} 可成交`);

function onClick() {
  // 自己的挂单点开编辑窗，与 CXOB 里点自己订单的行为一致。
  if (isOwnOrder.value) {
    void showBuffer(`FXO ${order.id.substring(0, 8)}`);
    return;
  }
  onPick(side, lots.value, price.value);
}
</script>

<template>
  <tr :class="$style.row" :title="hint" @click="onClick">
    <td :class="[C.ForExOrderBook.amount, $style.lots]">
      <div :class="isOwnOrder ? link.link : undefined">{{ fixed0(lots) }}</div>
    </td>
    <td
      :class="[
        side === 'buy' ? C.ForExOrderBook.offerPrice : C.ForExOrderBook.requestPrice,
        C.ForExOrderBook.amount,
        $style.price,
      ]">
      <div>{{ price }}</div>
    </td>
  </tr>
</template>

<style module>
.row {
  cursor: pointer;
}

.row:hover {
  background-color: var(--rp-skin-hover, rgba(128, 128, 128, 0.2));
}

.lots {
  text-align: right;
}

.price {
  text-align: right;
}
</style>
