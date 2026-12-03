<script setup lang="ts">
// 基地就近分组：把「两两距离都不超过 N 跳」的基地聚成一组，当作一条航线的候选。
//
// 跳跃数复用 PSEARCH 的 BFS 距离表（routesStore 全量星图 + 在线网关），
// 基地与产物读 userData / sitesStore，分组读写 BSN 用的 userData.baseGroups。
//
// 聚类用「全连接」口径而不是连通分量：组内任意两座基地都必须 ≤ 阈值。
// 否则 A-B 3 跳、B-C 3 跳会把相隔 6 跳的 A、C 并进同一组，跑一条航线并不顺。
//
// 页面上半部是「建议组合」——只拿还没分组的基地算，命名后写入即成为正式分组；
// 下半部是「已有分组」——直接读 userData.baseGroups，可重命名、并入别的组、逐基地移出。
import { computed, ref, watch } from 'vue';
import SectionHeader from '@src/components/SectionHeader.vue';
import Tooltip from '@src/components/Tooltip.vue';
import { getEntityNameFromAddress } from '@src/infrastructure/prun-api/data/addresses';
import { sitesStore } from '@src/infrastructure/prun-api/data/sites';
import { routesStore } from '@src/infrastructure/fio/routes';
import { userData } from '@src/store/user-data';
import { setBaseGroups } from '@src/core/base-groups';
import { jumpsFor, jumpsToSystem, systemOfPlanet, type Jumps } from '../PSEARCH/psearch-jumps';

const DEFAULT_LIMIT = 3;
const LIMIT_KEY = 'rp-bsr-jump-limit';
const CX_CODES = ['AI1', 'CI1', 'IC1', 'NC1'] as const;

function loadLimit(): number {
  const raw = Number(localStorage.getItem(LIMIT_KEY));
  return Number.isFinite(raw) && raw >= 1 && raw <= 8 ? raw : DEFAULT_LIMIT;
}

/** 同一条航线允许的最大跳数：组内任意两座基地都不超过它。 */
const limit = ref(loadLimit());
watch(limit, value => {
  const rounded = Math.round(value);
  const next = Math.min(8, Math.max(1, Number.isFinite(rounded) ? rounded : DEFAULT_LIMIT));
  if (next !== value) {
    limit.value = next;
    return;
  }
  localStorage.setItem(LIMIT_KEY, String(next));
});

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

interface NamedGroup {
  name: string;
  bases: BaseEntry[];
  maxJumps: number | undefined;
  over: boolean;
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

// 星系间距离是纯函数结果，按星图版本整体失效，省得每处调用各建一张 BFS 表。
let distanceVersion = -1;
const distanceCache = new Map<string, number | undefined>();

function distance(a: BaseEntry, b: BaseEntry): number | undefined {
  if (a.system === b.system) {
    return 0;
  }
  if (distanceVersion !== routesStore.version) {
    distanceCache.clear();
    distanceVersion = routesStore.version;
  }
  const key = a.system < b.system ? `${a.system}|${b.system}` : `${b.system}|${a.system}`;
  if (!distanceCache.has(key)) {
    distanceCache.set(key, jumpsToSystem(a.naturalId, b.system));
  }
  return distanceCache.get(key);
}

/** 组内最远的一对跳数；有取不到距离的成员时返回 undefined。 */
function maxPairwise(list: BaseEntry[]): number | undefined {
  let max = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const dist = distance(list[i], list[j]);
      if (dist === undefined) {
        return undefined;
      }
      if (dist > max) {
        max = dist;
      }
    }
  }
  return max;
}

/**
 * 全连接贪心聚类：新成员必须与组内每一座都在阈值内；同样合格时选更紧的那组。
 * 传入列表的顺序决定结果，所以 bases 已按别名排序。
 */
function cluster(list: BaseEntry[], threshold: number): Cluster[] {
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
      if (usable && max <= threshold && max < targetMax) {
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
  return groups;
}

/** 已有分组：按 userData.baseGroups 聚合，并校验组内是否真的在阈值内。 */
const namedGroups = computed<NamedGroup[]>(() => {
  const map = new Map<string, BaseEntry[]>();
  for (const base of bases.value) {
    for (const name of base.groups) {
      const key = name.toLowerCase();
      const list = map.get(key);
      if (list) {
        list.push(base);
      } else {
        map.set(key, [base]);
      }
    }
  }
  const out: NamedGroup[] = [];
  for (const [key, list] of map) {
    const maxJumps = maxPairwise(list);
    out.push({
      name: list[0].groups.find(x => x.toLowerCase() === key) ?? key,
      bases: list,
      maxJumps,
      over: maxJumps === undefined || maxJumps > limit.value,
    });
  }
  // 按组名稳定排序：之前按成员数排，移出一个基地整排就会重排，找起来乱。
  // numeric 让 R2 排在 R10 前面，sensitivity: 'base' 让大小写不影响顺序。
  out.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  return out;
});

/** 还没进任何分组的基地才参与「建议组合」。 */
const ungrouped = computed(() => bases.value.filter(x => x.groups.length === 0));

const clustered = computed(() => cluster(ungrouped.value, limit.value));
const suggestions = computed(() => clustered.value.filter(x => x.bases.length > 1));
const singles = computed(() =>
  clustered.value.filter(x => x.bases.length === 1).flatMap(x => x.bases),
);

const nameDrafts = ref<Record<string, string>>({});

/** 建议组的默认名：跳过已被占用的 R 编号，避免和已有分组撞名。 */
function defaultName(index: number): string {
  const used = new Set(namedGroups.value.map(x => x.name.toLowerCase()));
  let seen = 0;
  for (let i = 1; ; i++) {
    const candidate = `R${i}`;
    if (used.has(candidate.toLowerCase())) {
      continue;
    }
    if (seen === index) {
      return candidate;
    }
    seen++;
  }
}

function nameDraftFor(index: number): string {
  return nameDrafts.value[String(index)] ?? defaultName(index);
}

function setNameDraft(index: number, value: string) {
  nameDrafts.value = { ...nameDrafts.value, [String(index)]: value };
}

/** 把某组基地写成新的分组名：追加到这些基地的分组里，不动它们已有的其它分组。 */
function applyCluster(list: BaseEntry[], name: string) {
  const tag = name.trim();
  if (tag === '') {
    return;
  }
  for (const base of list) {
    if (base.groups.some(x => x.toLowerCase() === tag.toLowerCase())) {
      continue;
    }
    setBaseGroups(base.siteId, [...base.groups, tag]);
  }
}

/** 把 base 加进某个已有分组。 */
function addToGroup(base: BaseEntry, name: string) {
  if (name === '') {
    return;
  }
  if (base.groups.some(x => x.toLowerCase() === name.toLowerCase())) {
    return;
  }
  setBaseGroups(base.siteId, [...base.groups, name]);
}

/** 把 base 从某个分组里移出（它的其它分组保留）。 */
function removeFromGroup(base: BaseEntry, name: string) {
  setBaseGroups(
    base.siteId,
    base.groups.filter(x => x.toLowerCase() !== name.toLowerCase()),
  );
}

/** 重命名 / 并入：把 from 这个名字整体换成 to（同一个基地上会去重）。 */
function rewriteGroup(from: string, to: string) {
  const tag = to.trim();
  if (tag === '' || tag.toLowerCase() === from.toLowerCase()) {
    return;
  }
  for (const base of bases.value) {
    if (!base.groups.some(x => x.toLowerCase() === from.toLowerCase())) {
      continue;
    }
    setBaseGroups(
      base.siteId,
      base.groups.map(x => (x.toLowerCase() === from.toLowerCase() ? tag : x)),
    );
  }
}

const renameDrafts = ref<Record<string, string>>({});

function renameDraftFor(name: string): string {
  return renameDrafts.value[name] ?? '';
}

function setRenameDraft(name: string, value: string) {
  renameDrafts.value = { ...renameDrafts.value, [name]: value };
}

function commitRename(name: string) {
  const next = (renameDrafts.value[name] ?? '').trim();
  if (next === '') {
    return;
  }
  rewriteGroup(name, next);
  const copy = { ...renameDrafts.value };
  delete copy[name];
  renameDrafts.value = copy;
}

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

function onPickGroup(base: BaseEntry, event: Event) {
  const select = event.target as HTMLSelectElement;
  addToGroup(base, select.value);
  select.value = '';
}

function onMergeGroup(from: string, event: Event) {
  const select = event.target as HTMLSelectElement;
  rewriteGroup(from, select.value);
  select.value = '';
}

// 三处表格共用一份列宽，否则每张卡各写一套百分比，不同组的列边界就会错开。
// 全部给百分比且合计正好 100%：留一列 auto 的话，Chrome 会把剩余宽度分一半给
// 一个看不见的匿名列，表格右侧凭空多出一条空白，产物列也被压成一半宽。
// 基地 20% + 产物 23% 决定 4 个跳数列的起点，这两列收窄，跳数区整块就往左压；
// 操作列右对齐，它宽出来的空白落在下拉框左边，比挤在表格最右侧好看。
const COL_WIDTHS = ['20%', '23%', '6.5%', '6.5%', '6.5%', '6.5%', '31%'] as const;

const limitHint = '同一条航线允许的最大跳数：组内任意两座基地都不超过它。改完立即重算。';
const jumpHint =
  '跳数取自星图（天然连接 + 在线网关）的最短路径。四个数字分别到 AI1 / CI1 / IC1 / NC1，加粗那个是最近的交易所。';
const writeHint =
  '写进基地的分组标签（XIT BSN 里能看到），只追加、不删除你已有的分组；FLEET 的产业链环线按分组载入基地。';
</script>

<template>
  <SectionHeader>基地就近分组</SectionHeader>
  <div :class="$style.toolbar">
    <span :class="$style.badge">基地 {{ bases.length }}</span>
    <span :class="$style.badge">已分组 {{ bases.length - ungrouped.length }}</span>
    <span :class="$style.badge">未分组 {{ ungrouped.length }}</span>
    <label :class="$style.limit">
      ≤
      <input
        v-model.number="limit"
        type="number"
        min="1"
        max="8"
        step="1"
        :class="$style.limitInput" />
      跳
      <Tooltip position="bottom" :max-width="300" :tooltip="limitHint" />
    </label>
  </div>

  <SectionHeader>建议组合</SectionHeader>
  <div :class="$style.hint">
    只拿尚未分组的基地算：组内两两不超过 {{ limit }} 跳。给个名字写进去，就成了正式分组。
    <Tooltip position="bottom" :max-width="300" :tooltip="writeHint" />
  </div>

  <div v-for="(group, index) in suggestions" :key="`s${index}`" :class="$style.card">
    <div :class="$style.cardHead">
      <span :class="$style.cardTitle">
        建议 {{ index + 1 }} · {{ group.bases.length }} 个基地 · 最远 {{ group.maxJumps }} 跳
      </span>
      <input
        :value="nameDraftFor(index)"
        :class="$style.nameInput"
        type="text"
        autocomplete="off"
        spellcheck="false"
        :aria-label="`建议 ${index + 1} 的分组名`"
        @input="setNameDraft(index, ($event.target as HTMLInputElement).value)" />
      <button
        type="button"
        :class="$style.applyButton"
        @click="applyCluster(group.bases, nameDraftFor(index))">
        写入分组
      </button>
    </div>
    <table :class="$style.table">
      <colgroup>
        <col v-for="(w, i) in COL_WIDTHS" :key="i" :style="w ? { width: w } : undefined" />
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
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-for="base in group.bases" :key="base.siteId">
          <td :class="$style.nameCell">
            <span :class="$style.nameInner">
              <span :class="$style.alias">{{ base.alias || base.planetName }}</span>
              <span :class="$style.naturalId">{{ base.naturalId }}</span>
            </span>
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
          <td :class="$style.actions">
            <select
              v-if="namedGroups.length > 0"
              :class="$style.picker"
              :aria-label="`把 ${base.naturalId} 移入已有分组`"
              @change="onPickGroup(base, $event)">
              <option value="">移入已有分组…</option>
              <option v-for="existing in namedGroups" :key="existing.name" :value="existing.name">
                {{ existing.name }}
              </option>
            </select>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div v-if="suggestions.length === 0" :class="$style.empty">
    未分组的基地里，没有两座在两两 {{ limit }} 跳以内。
  </div>

  <template v-if="singles.length > 0">
    <div :class="$style.hint">
      这些未分组基地与其它未分组基地都超过 {{ limit }} 跳，单独排一条航线更合适。
    </div>
    <div :class="$style.card">
      <table :class="$style.table">
        <colgroup>
          <col v-for="(w, i) in COL_WIDTHS" :key="i" :style="w ? { width: w } : undefined" />
        </colgroup>
        <thead>
          <tr>
            <th>基地</th>
            <th>产物</th>
            <th v-for="code in CX_CODES" :key="code" :class="$style.jumpHead">{{ code }}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="base in singles" :key="base.siteId">
            <td :class="$style.nameCell">
              <span :class="$style.nameInner">
                <span :class="$style.alias">{{ base.alias || base.planetName }}</span>
                <span :class="$style.naturalId">{{ base.naturalId }}</span>
              </span>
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
            <td :class="$style.actions">
              <select
                v-if="namedGroups.length > 0"
                :class="$style.picker"
                :aria-label="`把 ${base.naturalId} 移入已有分组`"
                @change="onPickGroup(base, $event)">
                <option value="">移入已有分组…</option>
                <option v-for="existing in namedGroups" :key="existing.name" :value="existing.name">
                  {{ existing.name }}
                </option>
              </select>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>

  <SectionHeader>已有分组</SectionHeader>
  <div :class="$style.hint">
    直接来自 XIT BSN 的分组标签；「最远」是组内任意两座基地的最大跳数，超过 {{ limit }} 跳会标黄。
  </div>

  <div
    v-for="group in namedGroups"
    :key="group.name"
    :class="[$style.card, group.over ? $style.cardOver : undefined]">
    <div :class="$style.cardHead">
      <span :class="$style.cardTitle">
        {{ group.name }} · {{ group.bases.length }} 个基地 ·
        <span :class="group.over ? $style.warn : undefined">
          最远 {{ group.maxJumps ?? '?' }} 跳{{ group.over ? '（超出阈值）' : '' }}
        </span>
      </span>
      <input
        :value="renameDraftFor(group.name)"
        :class="$style.nameInput"
        type="text"
        autocomplete="off"
        spellcheck="false"
        :placeholder="group.name"
        :aria-label="`把 ${group.name} 重命名为`"
        @input="setRenameDraft(group.name, ($event.target as HTMLInputElement).value)"
        @keyup.enter="commitRename(group.name)" />
      <button type="button" :class="$style.applyButton" @click="commitRename(group.name)">
        重命名
      </button>
      <select
        v-if="namedGroups.length > 1"
        :class="$style.picker"
        :aria-label="`把 ${group.name} 并入其它分组`"
        @change="onMergeGroup(group.name, $event)">
        <option value="">并入…</option>
        <option
          v-for="other in namedGroups.filter(x => x.name !== group.name)"
          :key="other.name"
          :value="other.name">
          {{ other.name }}
        </option>
      </select>
    </div>
    <table :class="$style.table">
      <colgroup>
        <col v-for="(w, i) in COL_WIDTHS" :key="i" :style="w ? { width: w } : undefined" />
      </colgroup>
      <thead>
        <tr>
          <th>基地</th>
          <th>产物</th>
          <th v-for="code in CX_CODES" :key="code" :class="$style.jumpHead">{{ code }}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-for="base in group.bases" :key="base.siteId">
          <td :class="$style.nameCell">
            <span :class="$style.nameInner">
              <span :class="$style.alias">{{ base.alias || base.planetName }}</span>
              <span :class="$style.naturalId">{{ base.naturalId }}</span>
            </span>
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
          <td :class="$style.actions">
            <button
              type="button"
              :class="$style.removeButton"
              @click="removeFromGroup(base, group.name)">
              移出
            </button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div v-if="namedGroups.length === 0" :class="$style.empty">
    还没有任何分组。把上面的建议组合命名后写入，或直接在 XIT BSN 里给基地填分组。
  </div>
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

.limit {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  opacity: 0.85;
}

.limitInput {
  width: 38px;
  font-size: 11px;
  text-align: center;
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
  /* 收到「标题 + 输入框 + 重命名 + 并入」刚好放下的宽度：
     窗口再宽也不铺开，卡片头右端的按钮和表格最后一列就能落在同一条竖线上。 */
  max-width: 490px;
}

.cardOver {
  border-color: rgba(196, 148, 60, 0.65);
}

.cardHead {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  background: var(--rp-skin-surface-alt, rgba(128, 128, 128, 0.12));
}

.cardTitle {
  /* 卡片宽度已经收到刚好放下这一行的程度，所以让它吃掉剩余（通常只有几像素），
     输入框/重命名/并入就贴住卡片右边，与表格最后一列右边缘对齐。 */
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.warn {
  color: #d0a24a;
}

.nameInput {
  flex: 0 0 92px;
  width: 92px;
  font-size: 11px;
}

.applyButton,
.removeButton {
  flex: 0 0 auto;
  font-size: 11px;
  line-height: 16px;
  padding: 0 6px;
  cursor: pointer;
}

.picker {
  font-size: 11px;
  max-width: 108px;
  /* 别让卡片头挤窄时把它压成一小截。 */
  flex: 0 0 auto;
}

/* 表格里那一列按内容收缩（不再撑满列宽），省得框里文字后面拖一大截空白；
   靠 text-align: right 贴住右边缘，与卡片头的下拉框对齐。 */
.actions .picker {
  width: auto;
  max-width: 100%;
  min-width: 0;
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

/* 下面这几个都得写成 `.table .x`：`.table th, .table td` 的特异性是 (0,1,1)，
   只写 `.jump` / `.actions`（(0,1,0)）会被它那条 text-align: left 顶掉，
   之前按钮和下拉框看着“没右对齐”就是这里被吃掉了。 */
.table .jumpHead {
  text-align: right;
}

.nameCell {
  /* 不要在这里写 display:flex：td 一旦不再是 table-cell，Chrome 会补一个匿名列，
     表格右侧凭空多出一条空白，剩余宽度也被白白分掉一半（产物列只剩 62px）。 */
  min-width: 0;
}

.nameInner {
  display: flex;
  align-items: baseline;
  gap: 4px;
  overflow: hidden;
}

.alias {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.naturalId {
  opacity: 0.6;
  font-size: 10px;
  flex: 0 0 auto;
  white-space: nowrap;
}

.products {
  opacity: 0.85;
}

.table .jump {
  text-align: right;
  font-variant-numeric: tabular-nums;
  opacity: 0.62;
}

.jumpBest {
  opacity: 1;
  font-weight: 600;
}

.table .actions {
  text-align: right;
  /* 右内边距和卡片头的 6px 对齐：移出按钮、移入/并入下拉框的右边缘才能和卡片头那个下拉框重合。 */
  padding-right: 6px;
}

.empty {
  padding: 10px 4px;
  opacity: 0.7;
  font-size: 12px;
}
</style>
