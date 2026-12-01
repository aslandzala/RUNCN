// 星图与跳跃数。
//
// 数据来源：FIO 的 `rest.fnar.net/systemstars`（固定数据，698 个星系 + 星系之间的
// 跳跃门连接，约 480 KB）。跳数的算法与 PRUNplanner 的 pathfinder 一致：从四个
// 交易所所在的星系各做一次 BFS，距离就是跳数；同一星系内为 0。
//
// 原始 JSON 不落盘：BFS 只留下「每个星系 → 四个 CX 的跳数」，约几 KB，
// 存 localStorage 7 天。游戏新增星系时重新拉一次即可。
import { ref } from 'vue';

const ENDPOINT = 'https://rest.fnar.net/systemstars';
const STORAGE_KEY = 'rp-psearch-jumps-v1';
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** 四个玩家交易所所在星系（Moria / Antares I / Benten / Hortus）。 */
export const CX_SYSTEMS = {
  AI1: '8ecf9670ba070d78cfb5537e8d9f1b6c',
  CI1: '92029ff27c1abe932bd2c61ee4c492c7',
  IC1: 'f2f57766ebaca9d69efae41ccf4d8853',
  NC1: '49b6615d39ccba05752b3be77b2ebf36',
} as const;

export type ExchangeCode = keyof typeof CX_SYSTEMS;
export type Jumps = Record<ExchangeCode, number>;

interface RawSystem {
  SystemId: string;
  Connections?: { ConnectingId: string }[] | null;
}

interface CachedJumps {
  savedAt: number;
  bySystem: Record<string, Jumps>;
}

let memory: CachedJumps | undefined;

/** 星图数据就绪后置 true：筛选要依赖它，失败/未就绪时不做跳跃筛选。 */
export const jumpsReady = ref(false);
export const jumpsError = ref(false);

function readStorage(): CachedJumps | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return undefined;
    }
    const parsed = JSON.parse(raw) as CachedJumps;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof parsed.savedAt !== 'number' ||
      typeof parsed.bySystem !== 'object'
    ) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

function isFresh(cache: CachedJumps): boolean {
  return Date.now() - cache.savedAt < TTL_MS;
}

/** 星系之间建无向图，从四个 CX 星系各 BFS 一次，得到每个系统的四个跳数。 */
function buildJumps(systems: readonly RawSystem[]): Record<string, Jumps> {
  const index = new Map(systems.map((system, i) => [system.SystemId, i]));
  const edges: number[][] = systems.map(() => []);
  for (let i = 0; i < systems.length; i++) {
    for (const connection of systems[i].Connections ?? []) {
      const j = index.get(connection.ConnectingId);
      if (j === undefined) {
        continue;
      }
      edges[i].push(j);
      edges[j].push(i);
    }
  }
  for (let i = 0; i < edges.length; i++) {
    edges[i] = [...new Set(edges[i])];
  }

  const distances = {} as Record<ExchangeCode, number[]>;
  for (const [code, systemId] of Object.entries(CX_SYSTEMS) as [ExchangeCode, string][]) {
    const start = index.get(systemId);
    const dist = new Array<number>(systems.length).fill(-1);
    if (start !== undefined) {
      dist[start] = 0;
      const queue = [start];
      for (let head = 0; head < queue.length; head++) {
        const v = queue[head];
        for (const w of edges[v]) {
          if (dist[w] < 0) {
            dist[w] = dist[v] + 1;
            queue.push(w);
          }
        }
      }
    }
    distances[code] = dist;
  }

  const bySystem: Record<string, Jumps> = {};
  for (let i = 0; i < systems.length; i++) {
    const jumps = {} as Jumps;
    let ok = true;
    for (const code of Object.keys(CX_SYSTEMS) as ExchangeCode[]) {
      const value = distances[code][i];
      if (value < 0) {
        ok = false;
        break;
      }
      jumps[code] = value;
    }
    // 和所有 CX 都不连通的星系没有意义，跳过。
    if (ok) {
      bySystem[systems[i].SystemId] = jumps;
    }
  }
  return bySystem;
}

/** 拉一次星图并算好跳数；已有新鲜缓存时直接返回。 */
export async function ensureJumps(): Promise<CachedJumps | undefined> {
  if (memory !== undefined && isFresh(memory)) {
    jumpsReady.value = true;
    return memory;
  }
  const cached = readStorage();
  if (cached !== undefined && isFresh(cached)) {
    memory = cached;
    jumpsReady.value = true;
    return cached;
  }
  try {
    const res = await fetch(ENDPOINT, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      jumpsError.value = true;
      return undefined;
    }
    const systems = (await res.json()) as RawSystem[];
    const cache: CachedJumps = { savedAt: Date.now(), bySystem: buildJumps(systems) };
    memory = cache;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
    } catch {
      // 超配额就只留内存态。
    }
    jumpsReady.value = true;
    return cache;
  } catch {
    jumpsError.value = true;
    return undefined;
  }
}

/** 某颗星球所在星系到四个交易所的跳数；数据没就绪或未知系统时返回 undefined。 */
export function jumpsFor(systemId: string): Jumps | undefined {
  if (systemId === '') {
    return undefined;
  }
  return memory?.bySystem[systemId];
}
