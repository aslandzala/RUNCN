<script setup lang="ts">
// XIT GOVH「基建建造」页：按 oog 的 infra-calc 口径，从 0 级起算行星项目 +
// 基础设施建筑 + 仓库升级所需的全部物料，联动本地订单簿报价与 XIT CBUY 采购。
// 系数与公式固化在 govh-buildings.ts，运行时零外部请求。

import PrunButton from '@src/components/PrunButton.vue';
import SectionHeader from '@src/components/SectionHeader.vue';
import Active from '@src/components/forms/Active.vue';
import TextInput from '@src/components/forms/TextInput.vue';
import MaterialIcon from '@src/components/MaterialIcon.vue';
import { showBuffer } from '@src/infrastructure/prun-ui/buffers';
import { materialsStore } from '@src/infrastructure/prun-api/data/materials';
import { formatCurrency } from '@src/utils/format';
import { setGovhQuote } from './govh-quote';
import { readPrices, subscribePrices } from './govh-prices';
import {
  BUILDING_MAX_LEVEL,
  PLANETARY_PROJECTS,
  SCALABLE_BUILDINGS,
  WAREHOUSE_CAPACITY_PER_LEVEL,
  WAREHOUSE_MAX_LEVEL,
  computeBuildMaterials,
  levelCost,
} from './govh-buildings';
import { NEED_LABELS, type InfraNeed } from './govh-model';
import { recommendLevels } from './govh-recommend';

import type { GovhSnapshot } from './govh-dom';

const props = defineProps<{
  defaultPlanet?: string;
  snapshot?: GovhSnapshot;
  governments?: readonly { label: string; value: string }[];
  government?: string;
  governmentPlaceholder?: string;
}>();
const emit = defineEmits<{ 'update:government': [value: string] }>();

const selectedProjects = ref<Set<string>>(new Set());
const levels = ref<Record<string, number>>(
  Object.fromEntries(SCALABLE_BUILDINGS.map(building => [building.code, 0])),
);
const warehouseLevel = ref(0);
const warehouseStart = ref(0);
// 起点：默认「当前等级」——政府已经建好的等级不重复算材料；切成「0 级」就是规划全新星球。
const fromCurrent = ref(true);

const startLevels = computed<Record<string, number>>(() => {
  const source = fromCurrent.value ? (props.snapshot?.levels ?? {}) : {};
  return Object.fromEntries(
    SCALABLE_BUILDINGS.map(building => [
      building.code,
      Math.min(source[building.code] ?? 0, BUILDING_MAX_LEVEL),
    ]),
  );
});

const warehouseStartLevel = computed(() => (fromCurrent.value ? warehouseStart.value : 0));

// 读到的当前等级直接作为目标下限：打开面板先看到「现状（0 材料）」，
// 把某一项往上调才产生增量材料。
watch(
  startLevels,
  next => {
    if (!fromCurrent.value) {
      return;
    }
    const merged = { ...levels.value };
    for (const building of SCALABLE_BUILDINGS) {
      const floor = next[building.code] ?? 0;
      if ((merged[building.code] ?? 0) < floor) {
        merged[building.code] = floor;
      }
    }
    levels.value = merged;
  },
  { immediate: true },
);

const selectedPlanet = computed(() => props.snapshot?.planet ?? props.government ?? '');
const destination = ref(props.defaultPlanet ?? '');
// 主面板切政府/星球时同步送货星球，但只在用户还没自己填过的时候覆盖。
watch(
  () => props.defaultPlanet,
  next => {
    if (next && destination.value.trim() === '') {
      destination.value = next;
    }
  },
);
const priceNonce = ref(0);
const info = ref('');
const disposed = ref(false);

const materials = computed(() =>
  computeBuildMaterials({
    projects: [...selectedProjects.value],
    levels: levels.value,
    startLevels: startLevels.value,
    warehouseLevel: warehouseLevel.value,
    startWarehouseLevel: warehouseStartLevel.value,
  }),
);

const tickers = computed(() => Object.keys(materials.value).sort());

function clampInt(value: number | string, max: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0;
  }
  return Math.min(Math.floor(parsed), max);
}

function normalizeLevels() {
  const next: Record<string, number> = {};
  for (const building of SCALABLE_BUILDINGS) {
    const floor = startLevels.value[building.code] ?? 0;
    next[building.code] = Math.max(
      floor,
      clampInt(levels.value[building.code] ?? 0, BUILDING_MAX_LEVEL),
    );
  }
  levels.value = next;
  warehouseLevel.value = Math.max(
    warehouseStartLevel.value,
    clampInt(warehouseLevel.value, WAREHOUSE_MAX_LEVEL),
  );
  warehouseStart.value = clampInt(warehouseStart.value, WAREHOUSE_MAX_LEVEL);
}

function toggleProject(id: string) {
  const next = new Set(selectedProjects.value);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  selectedProjects.value = next;
}

const prices = computed<Record<string, number | undefined>>(() => {
  void priceNonce.value; // 依赖：手动刷新时强制重算
  const live = readPrices(tickers.value);
  return Object.fromEntries(tickers.value.map(ticker => [ticker, live[ticker]?.price]));
});

const exchanges = computed<Record<string, string>>(() => {
  const live = readPrices(tickers.value);
  return Object.fromEntries(tickers.value.map(ticker => [ticker, live[ticker]?.exchange ?? '—']));
});

interface Row {
  ticker: string;
  amount: number;
  price: number | undefined;
  exchange: string;
  subtotal: number;
  weight: number;
  volume: number;
}

const rows = computed<Row[]>(() => {
  const list: Row[] = [];
  for (const ticker of tickers.value) {
    const amount = materials.value[ticker] ?? 0;
    const price = prices.value[ticker];
    const material = materialsStore.getByTicker(ticker);
    const weight = (material?.weight ?? 0) * amount;
    const volume = (material?.volume ?? 0) * amount;
    list.push({
      ticker,
      amount,
      price,
      exchange: exchanges.value[ticker] ?? '—',
      subtotal: (price ?? 0) * amount,
      weight,
      volume,
    });
  }
  return list.sort((a, b) => {
    const diff = b.subtotal - a.subtotal;
    return diff !== 0 ? diff : a.ticker.localeCompare(b.ticker);
  });
});

const totalCost = computed(() => rows.value.reduce((sum, row) => sum + row.subtotal, 0));
const totalWeight = computed(() => rows.value.reduce((sum, row) => sum + row.weight, 0));
const totalVolume = computed(() => rows.value.reduce((sum, row) => sum + row.volume, 0));
const pricedCount = computed(() => rows.value.filter(row => row.price !== undefined).length);
const isEmpty = computed(() => rows.value.length === 0);

const warehouseCapacity = computed(() => warehouseLevel.value * WAREHOUSE_CAPACITY_PER_LEVEL);

function materialsSummary(materials: Readonly<Record<string, number>>): string {
  return Object.entries(materials)
    .map(([ticker, amount]) => `${ticker}×${amount}`)
    .join(' · ');
}

async function refreshPrices() {
  priceNonce.value++;
  info.value = '正在从本地订单簿更新价格（不会连接任何外部网站）…';
  await subscribePrices(tickers.value, () => disposed.value, true);
  if (disposed.value) {
    return;
  }
  info.value = `本地订单簿已更新：${pricedCount.value} / ${tickers.value.length} 种物料有实时买一价`;
}

function openCbuy() {
  if (rows.value.length === 0) {
    info.value = '当前没有需要采购的物料。';
    return;
  }
  setGovhQuote({
    planet: destination.value.trim(),
    target: 1,
    kind: 'build',
    items: rows.value.map(row => ({ ticker: row.ticker, name: row.ticker, amount: row.amount })),
  });
  showBuffer('XIT CBUY GOVH');
}

function resetAll() {
  selectedProjects.value = new Set();
  levels.value = Object.fromEntries(
    SCALABLE_BUILDINGS.map(building => [building.code, startLevels.value[building.code] ?? 0]),
  );
  warehouseLevel.value = warehouseStartLevel.value;
}

// ── 按人口与满足度推荐配置 ──
// 成本口径：这一级所需材料的本地买价合计；缺报价的物料按 1 计价，只用于相对排序。
const recommendNote = ref('');

function stepCost(code: string, from: number, to: number): number {
  const building = SCALABLE_BUILDINGS.find(item => item.code === code);
  if (!building) {
    return 1;
  }
  let total = 0;
  for (const [ticker, base] of Object.entries(building.baseMaterials)) {
    total += levelCost(base, from, to) * (prices.value[ticker] ?? 1);
  }
  return total;
}

function applyRecommend() {
  const snapshot = props.snapshot;
  if (!snapshot) {
    info.value = '先在上方选择政府 / 星球，读到人口数据后才能推荐。';
    return;
  }
  const result = recommendLevels({
    population: snapshot.population,
    start: startLevels.value,
    fulfillment: snapshot.fulfillment,
    cost: stepCost,
  });
  levels.value = { ...levels.value, ...result.levels };
  const parts = (Object.keys(result.needs) as InfraNeed[]).map(need => {
    const item = result.needs[need];
    const total = item.provided + item.added;
    const percent = item.needed > 0 ? Math.min(100, Math.round((total / item.needed) * 100)) : 100;
    return `${NEED_LABELS[need]} ${percent}%`;
  });
  const tail =
    result.unmet.length > 0
      ? `；${result.unmet.map(need => NEED_LABELS[need]).join('、')}顶到 10 级仍不足，需要基地或其他来源`
      : '（送料率不足时按同比例折算）';
  recommendNote.value = `建议后满足度：${parts.join(' · ')}${tail}`;
}

// 物料集合随选择变化：每次变化都为缺报价的物料补订阅（内部按「物料.市场」去重，
// 重复调用不会重开窗口）。
watch(
  tickers,
  next => {
    void subscribePrices(next, () => disposed.value);
  },
  { immediate: true },
);

onUnmounted(() => {
  disposed.value = true;
});
</script>

<template>
  <div :class="$style.root" data-govh-build>
    <div :class="$style.lead">
      默认按「政府当前等级 → 目标等级」算增量；切到「0 级起」就是规划一座全新星球。
      行星项目一次性建造，基础设施建筑与仓库逐级累加，价格来自本地订单簿。
    </div>

    <div :class="$style.topBar">
      <Active label="管理的政府">
        <select
          :value="government"
          :class="$style.governmentSelect"
          data-govh-build-government
          @change="emit('update:government', ($event.target as HTMLSelectElement).value)">
          <option value="" disabled>{{ governmentPlaceholder ?? '选择我管理的政府' }}</option>
          <option v-for="option in governments ?? []" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </Active>
      <Active label="起点">
        <div :class="$style.modeGroup">
          <PrunButton
            :primary="fromCurrent"
            :dark="!fromCurrent"
            inline
            data-govh-build-from-current
            @click="fromCurrent = true"
            >当前等级 {{ selectedPlanet }}</PrunButton
          >
          <PrunButton
            :primary="!fromCurrent"
            :dark="fromCurrent"
            inline
            data-govh-build-from-zero
            @click="fromCurrent = false"
            >0 级起</PrunButton
          >
        </div>
      </Active>
    </div>

    <SectionHeader>行星项目（一次性建造）</SectionHeader>
    <div :class="$style.projects">
      <button
        v-for="project in PLANETARY_PROJECTS"
        :key="project.id"
        type="button"
        :class="[$style.projectCard, selectedProjects.has(project.id) && $style.projectActive]"
        :data-govh-build-project="project.id"
        @click="toggleProject(project.id)">
        <span :class="$style.projectName">{{ project.name }}</span>
        <span :class="$style.projectCode">{{ project.code }}</span>
        <span :class="$style.projectMats">{{ materialsSummary(project.materials) }}</span>
      </button>
    </div>

    <SectionHeader>基础设施建筑（{{ fromCurrent ? '当前等级起' : '0 级起' }}）</SectionHeader>
    <div :class="$style.recommendBar">
      <PrunButton dark data-govh-build-recommend @click="applyRecommend">
        按人口与满足度推荐
      </PrunButton>
      <span :class="$style.recommendNote">{{ recommendNote }}</span>
    </div>
    <div :class="$style.buildingGrid">
      <div v-for="building in SCALABLE_BUILDINGS" :key="building.code" :class="$style.buildingRow">
        <span :class="$style.buildingName">{{ building.code }} · {{ building.name }}</span>
        <span :class="$style.buildingRange">{{ startLevels[building.code] }} →</span>
        <input
          v-model.lazy="levels[building.code]"
          type="number"
          min="0"
          :max="BUILDING_MAX_LEVEL"
          :class="$style.levelInput"
          :data-govh-build-level="building.code"
          @change="normalizeLevels" />
        <span :class="$style.buildingUnit">级</span>
        <span :class="$style.buildingHint">
          1 级 {{ materialsSummary(building.baseMaterials) }}
        </span>
      </div>
    </div>

    <SectionHeader>仓库（每级 +{{ WAREHOUSE_CAPACITY_PER_LEVEL }} 容量）</SectionHeader>
    <div :class="$style.buildingGrid">
      <div :class="$style.buildingRow">
        <span :class="$style.buildingName">WAR · 仓库</span>
        <span :class="$style.buildingRange">
          <input
            v-model.lazy="warehouseStart"
            type="number"
            min="0"
            :max="WAREHOUSE_MAX_LEVEL"
            :class="$style.startInput"
            :disabled="!fromCurrent"
            data-govh-build-warehouse-start
            @change="normalizeLevels" />
          →
        </span>
        <input
          v-model.lazy="warehouseLevel"
          type="number"
          min="0"
          :max="WAREHOUSE_MAX_LEVEL"
          :class="$style.levelInput"
          data-govh-build-warehouse
          @change="normalizeLevels" />
        <span :class="$style.buildingUnit">级</span>
        <span :class="$style.buildingHint">容量 {{ warehouseCapacity }} t / m³</span>
      </div>
    </div>

    <SectionHeader>物料清单</SectionHeader>
    <div :class="$style.toolbar">
      <Active label="送货星球">
        <TextInput
          v-model="destination"
          :class="$style.planetInput"
          placeholder="留空则不指定"
          data-govh-build-planet />
      </Active>
      <PrunButton dark @click="refreshPrices">更新价格</PrunButton>
      <PrunButton dark @click="resetAll">清空</PrunButton>
      <PrunButton primary :disabled="isEmpty" data-govh-build-cbuy @click="openCbuy">
        CBUY 比价
      </PrunButton>
    </div>

    <div v-if="isEmpty" :class="$style.empty">
      选择行星项目、或把某个建筑 / 仓库的目标等级调到 0 以上，右侧物料清单会自动算出。
    </div>
    <div v-else :class="$style.tableWrap">
      <table :class="$style.table">
        <thead>
          <tr>
            <th>物料</th>
            <th :class="$style.num">数量</th>
            <th :class="$style.num">单价</th>
            <th :class="$style.num">小计</th>
            <th :class="$style.num">重量</th>
            <th :class="$style.num">体积</th>
            <th>市场</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.ticker" :data-govh-build-row="row.ticker">
            <td>
              <MaterialIcon :ticker="row.ticker" />
              {{ row.ticker }}
            </td>
            <td :class="$style.num">{{ row.amount }}</td>
            <td :class="$style.num">
              {{ row.price === undefined ? '—' : formatCurrency(row.price) }}
            </td>
            <td :class="$style.num">{{ formatCurrency(row.subtotal) }}</td>
            <td :class="$style.num">{{ row.weight.toFixed(2) }} t</td>
            <td :class="$style.num">{{ row.volume.toFixed(2) }} m³</td>
            <td>{{ row.exchange }}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr :class="$style.totalRow">
            <td>合计（{{ rows.length }} 种）</td>
            <td :class="$style.num" />
            <td :class="$style.num" />
            <td :class="$style.num" data-govh-build-total>{{ formatCurrency(totalCost) }}</td>
            <td :class="$style.num">{{ totalWeight.toFixed(2) }} t</td>
            <td :class="$style.num">{{ totalVolume.toFixed(2) }} m³</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>

    <div :class="$style.note">
      建筑每级成本 = round(基准 × 1.15^(等级−1)) 逐级累加，等级上限 {{ BUILDING_MAX_LEVEL }}；
      仓库按每级倍数 {{ '1/1/1/2/2/3…' }} 累加，上限 {{ WAREHOUSE_MAX_LEVEL }} 级。 价格口径与 BPC /
      CBUY 相同（四个玩家市场的最低有量买价，1:1 不换算汇率）。
    </div>
    <div v-if="info" :class="$style.info">{{ info }}</div>
  </div>
</template>

<style module>
.root {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.25rem 0.5rem;
  font-size: 0.92em;
}

.lead {
  opacity: 0.75;
}

.topBar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.75rem;
}

.governmentSelect {
  min-width: 14em;
}

.modeGroup {
  display: flex;
  gap: 4px;
}

.recommendBar {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.recommendNote {
  font-size: 0.85em;
  opacity: 0.7;
}

.startInput {
  width: 2.6em;
  text-align: right;
}

.projects {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 0.35rem;
}

.projectCard {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0.35rem 0.45rem;
  border: 1px solid rgba(128, 128, 128, 0.35);
  border-radius: 3px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.projectActive {
  background-image: linear-gradient(rgba(47, 110, 168, 0.22), rgba(47, 110, 168, 0.22));
  border-color: #2f6ea8;
}

.projectName {
  font-weight: 600;
}

.projectCode,
.projectMats {
  font-size: 0.85em;
  opacity: 0.7;
}

.buildingGrid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 0.15rem 0.75rem;
}

.buildingRow {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  padding: 1px 0;
}

.buildingName {
  min-width: 8.5em;
  white-space: nowrap;
}

.buildingRange {
  opacity: 0.6;
}

.levelInput {
  width: 3em;
  text-align: right;
}

.buildingUnit {
  opacity: 0.6;
}

.buildingHint {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.85em;
  opacity: 0.55;
}

.toolbar {
  display: flex;
  align-items: flex-end;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.planetInput {
  width: 9em;
}

.tableWrap {
  overflow-x: auto;
}

.table {
  width: 100%;
  border-collapse: collapse;
}

.table th,
.table td {
  padding: 1px 6px;
  white-space: nowrap;
  text-align: left;
}

.table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.table th {
  border-bottom: 1px solid rgba(128, 128, 128, 0.45);
  font-weight: 600;
}

.totalRow td {
  border-top: 1px solid rgba(128, 128, 128, 0.45);
  font-weight: 600;
}

.empty {
  opacity: 0.7;
  padding: 0.35rem 0;
}

.note {
  font-size: 0.85em;
  opacity: 0.6;
}

.info {
  font-size: 0.85em;
  opacity: 0.75;
}
</style>
