<script setup lang="ts">
// 基地就近分组：把「两两距离都不超过 N 跳」的基地聚成一组，当作一条航线的候选。
//
// 数据来源：跳跃数复用 PSEARCH 的 BFS 距离表（routesStore 全量星图 + 在线网关），
// 基地与产物读 userData / sitesStore，分组写回 BSN 用的 userData.baseGroups。
//
// 聚类用「全连接」口径而不是连通分量：组内任意两座基地都必须 ≤ 阈值。
// 否则 A-B 3 跳、B-C 3 跳会把 A、C 并进同一组，而它们实际相隔 6 跳，跑一条航线并不顺。
import { computed, ref } from 'vue';
import SectionHeader from '@src/components/SectionHeader.vue';
import Tooltip from '@src/components/Tooltip.vue';
import { getEntityNameFromAddress } from '@src/infrastructure/prun-api/data/addresses';
import { sitesStore } from '@src/infrastructure/prun-api/data/sites';
import { userData } from '@src/store/user-data';
import { setBaseGroups } from '@src/core/base-groups';
import { jumpsFor, jumpsToSystem, systemOfPlanet, type Jumps } from '../PSEARCH/psearch-jumps';

/** 同一条航线允许的最大跳数：组内任意两座基地都不超过它。 */
const LIMIT = 3;

const CX_CODES = ['AI1', 'CI1', 'IC1', 'NC1'] as const;

interface BaseEntry {
  siteId: string;
  naturalId: string;
  planetName: string;
  alias: string;
  products: string[];
  groups: string[];
  system: string;
  jumps: Jumps | undefined;
}

interface Cluster {
  bases: BaseEntry[];
  maxJumps: number;
}

const bases = computed<BaseEntry[]>(() => {
  const out: BaseEntry[] = [];
  for (const site of sitesStore.all.value ?? []) {
    // AddressLine 的兜底变体上 entity 是可选的，逐级判空；取不到星球就跳过。
    const naturalId = site.address.lines.find(x => x.type === 'PLANET')?.entity?.naturalId;
    if (!naturalId) {
      continue;
    }
    out.push({
      siteId: site.siteId,
      naturalId,
      planetName: getEntityNameFromAddress(site.address) ?? naturalId,
      alias: userData.baseAliases[site.siteId] ?? '',
      products: userData.baseProducts[site.siteId] ?? [],
      groups: userData.baseGroups[site.siteId] ?? [],
      system: systemOfPlanet(naturalId),
      jumps: jumpsFor(naturalId),
    });
  }
  // 有别名的排前面（按别名），其余按自然 ID：聚类按这个顺序贪心，顺序稳定结果才稳定。
  out.sort((a, b) => {
    if (a.alias && b.alias) {
      return a.alias.toLowerCase().localeCompare(b.alias.toLowerCase());
    }
    if (a.alias) {
      return -1;
    }
    if (b.alias) {
      return 1;
    }
    return a.naturalId.localeCompare(b.naturalId);
  });
  return out;
});

const clustering = computed<{ groups: Cluster[]; singles: BaseEntry[] }>(() => {
  const list = bases.value;
  // 一次计算内共用距离表，避免同一对星球反复做 BFS。
  const matrix = new Map<string, number | undefined>();
  const distance = (a: BaseEntry, b: BaseEntry): number | undefined => {
    if (a.system === b.system) {
      return 0;
    }
    const key = a.system < b.system ? `${a.system}|${b.system}` : `${b.system}|${a.system}`;
    if (!matrix.has(key)) {
      matrix.set(key, jumpsToSystem(a.naturalId, b.system));
    }
    return matrix.get(key);
  };

  const groups: Cluster[] = [];
  for (const base of list) {
    let target: Cluster | undefined;
    let targetMax = Infinity;
    for (const group of groups) {
      let max = 0;
      let usable = true;
      for (const member of group.bases) {
        const dist = distance(base, member);
        if (dist === undefined) {
          usable = false;
          break;
        }
        if (dist > max) {
          max = dist;
        }
      }
      // 全连接：新成员与组内每一座都要在阈值内；同样合格时选「更紧」的那组。
      if (usable && max <= LIMIT && max < targetMax) {
        target = group;
        targetMax = max;
      }
    }
    if (target) {
      target.bases.push(base);
      target.maxJumps = Math.max(target.maxJumps, targetMax);
    } else {
      groups.push({ bases: [base], maxJumps: 0 });
    }
  }

  return {
    groups: groups.filter(x => x.bases.length > 1),
    singles: groups.filter(x => x.bases.length === 1).flatMap(x => x.bases),
  };
});

const clusters = computed(() => clustering.value.groups);
const singles = computed(() => clustering.value.singles);
const applied = ref<number[]>([]);

/** 组内到交易所最近的那一个，用来提示这条航线更适合卖给谁。 */
function bestJump(base: BaseEntry): number | undefined {
  if (!base.jumps) {
    return undefined;
  }
  return Math.min(...CX_CODES.map(code => base.jumps![code]));
}

function jumpOf(base: BaseEntry, code: (typeof CX_CODES)[number]): number | undefined {
  return base.jumps?.[code];
}

/** 把组号追加进 BSN 的分组标签：只加不清，手写的分组保持原样。 */
function applyCluster(cluster: Cluster, index: number) {
  const tag = `R${index + 1}`;
  for (const base of cluster.bases) {
    const current = userData.baseGroups[base.siteId] ?? [];
    if (current.some(x => x.toLowerCase() === tag.toLowerCase())) {
      continue;
    }
    setBaseGroups(base.siteId, [...current, tag]);
  }
  if (!applied.value.includes(index)) {
    applied.value = [...applied.value, index];
  }
}

function applyAll() {
  for (const [index, cluster] of clusters.value.entries()) {
    applyCluster(cluster, index);
  }
}

const jumpHint =
  '跳数取自星图（天然连接 + 在线网关）的最短路径。四个数字分别到 AI1 / CI1 / IC1 / NC1，加粗那个是最近的交易所。';
const writeHint =
  '把组号（R1、R2…）追加到对应基地的分组标签里，XIT BSN 能看到；不会删除或覆盖你手工填的分组。';
</script>

<template>
  <SectionHeader>基地就近分组</SectionHeader>
  <div :class="$style.toolbar">
    <span :class="$style.badge">基地 {{ bases.length }}</span>
    <span :class="$style.badge">成组 {{ clusters.length }}</span>
    <span :class="$style.badge">落单 {{ singles.length }}</span>
    <span :class="$style.badge">≤ {{ LIMIT }} 跳</span>
    <span :class="$style.spacer" />
    <button
      v-if="clusters.length > 0"
      type="button"
      :class="$style.applyButton"
      :disabled="applied.length >= clusters.length"
      @click="applyAll">
      {{ applied.length >= clusters.length ? '已全部写入' : '全部写为分组' }}
    </button>
  </div>
  <div :class="$style.hint">
    同一组内的基地两两不超过 {{ LIMIT }} 跳，适合排在同一条航线上。
    <Tooltip position="bottom" :max-width="300" :tooltip="writeHint" />
  </div>

  <div v-for="(cluster, index) in clusters" :key="index" :class="$style.card">
    <div :class="$style.cardHead">
      <span :class="$style.cardTitle">
        组 {{ index + 1 }} · {{ cluster.bases.length }} 个基地 · 组内最远 {{ cluster.maxJumps }} 跳
      </span>
      <button
        type="button"
        :class="$style.applyButton"
        :disabled="applied.includes(index)"
        @click="applyCluster(cluster, index)">
        {{ applied.includes(index) ? `已写入 R${index + 1}` : `写为 R${index + 1}` }}
      </button>
    </div>
    <table :class="$style.table">
      <colgroup>
        <col style="width: 36%" />
        <col style="width: 26%" />
        <col style="width: 9.5%" />
        <col style="width: 9.5%" />
        <col style="width: 9.5%" />
        <col style="width: 9.5%" />
      </colgroup>
      <thead>
        <tr>
          <th>基地</th>
          <th>产物</th>
          <th v-for="code in CX_CODES" :key="code" :class="$style.jumpHead">
            {{ code }}
            <Tooltip
              v-if="code === CX_CODES[0]"
              position="bottom"
              :max-width="300"
              :tooltip="jumpHint" />
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="base in cluster.bases" :key="base.siteId">
          <td :class="$style.nameCell">
            <span :class="$style.alias">{{ base.alias || base.planetName }}</span>
            <span :class="$style.naturalId">{{ base.naturalId }}</span>
          </td>
          <td :class="$style.products">{{ base.products.join(' ') || '—' }}</td>
          <td
            v-for="code in CX_CODES"
            :key="code"
            :class="[
              $style.jump,
              jumpOf(base, code) !== undefined && jumpOf(base, code) === bestJump(base)
                ? $style.jumpBest
                : undefined,
            ]">
            {{ jumpOf(base, code) ?? '–' }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div v-if="clusters.length === 0" :class="$style.empty">
    没有两座基地在两两 {{ LIMIT }} 跳以内，按当前星图无法组成航线。
  </div>

  <template v-if="singles.length > 0">
    <SectionHeader>落单基地</SectionHeader>
    <div :class="$style.hint"
      >这些基地与其它任何基地都超过 {{ LIMIT }} 跳，单独排一条航线更合适。</div
    >
    <table :class="$style.table">
      <colgroup>
        <col style="width: 36%" />
        <col style="width: 26%" />
        <col style="width: 9.5%" />
        <col style="width: 9.5%" />
        <col style="width: 9.5%" />
        <col style="width: 9.5%" />
      </colgroup>
      <thead>
        <tr>
          <th>基地</th>
          <th>产物</th>
          <th v-for="code in CX_CODES" :key="code" :class="$style.jumpHead">{{ code }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="base in singles" :key="base.siteId">
          <td :class="$style.nameCell">
            <span :class="$style.alias">{{ base.alias || base.planetName }}</span>
            <span :class="$style.naturalId">{{ base.naturalId }}</span>
          </td>
          <td :class="$style.products">{{ base.products.join(' ') || '—' }}</td>
          <td
            v-for="code in CX_CODES"
            :key="code"
            :class="[
              $style.jump,
              jumpOf(base, code) !== undefined && jumpOf(base, code) === bestJump(base)
                ? $style.jumpBest
                : undefined,
            ]">
            {{ jumpOf(base, code) ?? '–' }}
          </td>
        </tr>
      </tbody>
    </table>
  </template>
</template>

<style module>
.toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0 4px;
  flex-wrap: wrap;
}

.badge {
  padding: 0 6px;
  border-radius: 9px;
  font-size: 11px;
  line-height: 18px;
  background: var(--rp-skin-surface-alt, rgba(128, 128, 128, 0.16));
  opacity: 0.9;
}

.spacer {
  flex: 1 1 auto;
}

.hint {
  font-size: 11px;
  opacity: 0.72;
  padding: 0 0 6px;
}

.card {
  border: 1px solid var(--rp-skin-border, rgba(128, 128, 128, 0.35));
  border-radius: 4px;
  margin-bottom: 6px;
  overflow: hidden;
}

.cardHead {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 6px;
  background: var(--rp-skin-surface-alt, rgba(128, 128, 128, 0.12));
}

.cardTitle {
  flex: 1 1 auto;
  font-size: 12px;
  font-weight: 600;
}

.applyButton {
  flex: 0 0 auto;
  font-size: 11px;
  line-height: 16px;
  padding: 0 6px;
  cursor: pointer;
}

.applyButton:disabled {
  cursor: default;
  opacity: 0.55;
}

.table {
  width: 100%;
  table-layout: fixed;
}

.table th,
.table td {
  padding: 1px 4px;
  font-size: 11px;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.jumpHead {
  text-align: right;
}

.nameCell {
  display: flex;
  align-items: baseline;
  gap: 4px;
}

.alias {
  font-weight: 600;
}

.naturalId {
  opacity: 0.6;
  font-size: 10px;
}

.products {
  opacity: 0.85;
}

.jump {
  text-align: right;
  font-variant-numeric: tabular-nums;
  opacity: 0.62;
}

.jumpBest {
  opacity: 1;
  font-weight: 600;
}

.empty {
  padding: 10px 4px;
  opacity: 0.7;
  font-size: 12px;
}
</style>
