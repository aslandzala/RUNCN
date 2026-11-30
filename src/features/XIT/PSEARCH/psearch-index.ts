// 行星搜索的数据层。
//
// 数据来源：PRUNplanner 的搜索索引 `api.prunplanner.org/data/planets/search-index/`。
// 为什么不用游戏内的数据：游戏只缓存玩家去过的星球，全量必须外部取；而 FIO 的
// `/planet/allplanets/full` 是 34 MB（含建造需求、投票等我们不需要的字段），这个
// 索引只有 3.7 MB 且已经把「设施 / COGC 项目 / 可用地块 / 资源日产」聚合好了。
// 该接口是公开 GET、无鉴权，游戏页内可直接跨域取（已验证 200）。
//
// 4576 颗星球的原始 JSON 不适合每天重拉：这里落一份精简记录到 localStorage，
// 12 小时 TTL，到期或点「更新数据」才重新拉。

/** 每颗星球的一种资源。daily 是按当前已建采掘场折算的日产，maxDaily 是满配上限。 */
export interface PlanetResource {
  ticker: string;
  type: string;
  daily: number;
  maxDaily: number;
}

export interface SearchPlanet {
  id: string;
  name: string;
  /** true = 岩质（可建基地）；false = 气态 */
  surface: boolean;
  gravity: PlanetTrait;
  pressure: PlanetTrait;
  temperature: PlanetTrait;
  /** 0~1 的小数，界面按百分比展示 */
  fertility: number;
  /** COGC 当前项目状态：ACTIVE / PLANNED / ON_STRIKE；没有 COGC 时为 null */
  cogcStatus: string | null;
  /** COGC 正在/即将执行的项目类型（ADVERTISING_* / WORKFORCE_*） */
  cogcPrograms: string[];
  hasLocalMarket: boolean;
  hasCogc: boolean;
  hasWarehouse: boolean;
  hasAdm: boolean;
  hasShipyard: boolean;
  plotsTotal: number;
  plotsUsed: number;
  ghostSites: number;
  resources: PlanetResource[];
}

export type PlanetTrait = 'LOW' | 'NORMAL' | 'HIGH';

interface RawResource {
  material_ticker: string;
  resource_type: string;
  daily_extraction: number;
  max_daily_extraction: number;
}

interface RawPlanet {
  planet_natural_id: string;
  planet_name: string;
  surface: boolean;
  gravity_type: PlanetTrait;
  pressure_type: PlanetTrait;
  temperature_type: PlanetTrait;
  fertility: number;
  cogc_program_status: string | null;
  cogc_programs: { program_type?: string | null }[] | null;
  has_localmarket: boolean;
  has_chamberofcommerce: boolean;
  has_warehouse: boolean;
  has_administrationcenter: boolean;
  has_shipyard: boolean;
  plots_total: number;
  plots_used: number;
  ghost_sites: number;
  resources: RawResource[] | null;
}

const ENDPOINT = 'https://api.prunplanner.org/data/planets/search-index/';
// v2：v1 的缓存里 COGC 项目没去重（同一项目 ACTIVE + PLANNED 两条），
// 换 key 让旧缓存自然失效，重新拉一次。
const STORAGE_KEY = 'rp-psearch-index-v2';
const TTL_MS = 12 * 60 * 60 * 1000;

interface CachedIndex {
  savedAt: number;
  planets: SearchPlanet[];
}

let memory: CachedIndex | undefined;

function toSearchPlanet(raw: RawPlanet): SearchPlanet {
  return {
    id: raw.planet_natural_id,
    name: raw.planet_name || raw.planet_natural_id,
    surface: raw.surface,
    gravity: raw.gravity_type,
    pressure: raw.pressure_type,
    temperature: raw.temperature_type,
    fertility: raw.fertility ?? -1,
    cogcStatus: raw.cogc_program_status ?? null,
    // 同一项目会同时有 ACTIVE 与 PLANNED 两条记录，去重后界面才不会出现「农业 · 农业」。
    cogcPrograms: [
      ...new Set(
        (raw.cogc_programs ?? [])
          .map(p => p.program_type)
          .filter((p): p is string => typeof p === 'string' && p !== ''),
      ),
    ],
    hasLocalMarket: raw.has_localmarket,
    hasCogc: raw.has_chamberofcommerce,
    hasWarehouse: raw.has_warehouse,
    hasAdm: raw.has_administrationcenter,
    hasShipyard: raw.has_shipyard,
    plotsTotal: raw.plots_total ?? 0,
    plotsUsed: raw.plots_used ?? 0,
    ghostSites: raw.ghost_sites ?? 0,
    resources: (raw.resources ?? []).map(r => ({
      ticker: r.material_ticker,
      type: r.resource_type,
      daily: r.daily_extraction,
      maxDaily: r.max_daily_extraction,
    })),
  };
}

export function readCache(): CachedIndex | undefined {
  if (memory !== undefined) {
    return memory;
  }
  try {
    const text = window.localStorage.getItem(STORAGE_KEY);
    if (text === null) {
      return undefined;
    }
    const parsed = JSON.parse(text) as CachedIndex;
    // 结构变了（版本号不在 key 里时靠字段判定）就当没缓存，避免用到半截数据。
    if (!Array.isArray(parsed.planets) || typeof parsed.savedAt !== 'number') {
      return undefined;
    }
    // 兜底去重：缓存可能来自更早的版本，列表里出现「农业 · 农业」很难看。
    for (const planet of parsed.planets) {
      if (planet.cogcPrograms.length > 1) {
        planet.cogcPrograms = [...new Set(planet.cogcPrograms)];
      }
    }
    memory = parsed;
    return parsed;
  } catch {
    return undefined;
  }
}

export function isFresh(cache: CachedIndex): boolean {
  return Date.now() - cache.savedAt < TTL_MS;
}

/** 拉取并覆盖缓存。失败时抛出，由调用方展示错误。 */
export async function refreshIndex(): Promise<CachedIndex> {
  const res = await fetch(ENDPOINT, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const raw = (await res.json()) as RawPlanet[];
  const planets = raw.map(toSearchPlanet);
  const cache: CachedIndex = { savedAt: Date.now(), planets };
  memory = cache;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // 超出配额就只留内存：下次打开重新拉，不影响本次使用。
  }
  return cache;
}

/** COGC 项目的中文名。索引里的值是游戏枚举，界面直接显示英文太硬。 */
export const COGC_PROGRAM_LABELS: Record<string, string> = {
  ADVERTISING_AGRICULTURE: '农业',
  ADVERTISING_CHEMISTRY: '化工',
  ADVERTISING_CONSTRUCTION: '土木',
  ADVERTISING_ELECTRONICS: '电子',
  ADVERTISING_FOOD_INDUSTRIES: '食品',
  ADVERTISING_FUEL_REFINING: '燃料',
  ADVERTISING_MANUFACTURING: '制造',
  ADVERTISING_METALLURGY: '冶金',
  ADVERTISING_RESOURCE_EXTRACTION: '开采',
  WORKFORCE_PIONEERS: '先驱者',
  WORKFORCE_SETTLERS: '定居者',
  WORKFORCE_TECHNICIANS: '技工',
  WORKFORCE_ENGINEERS: '工程师',
  WORKFORCE_SCIENTISTS: '科学家',
};

export const COGC_PROGRAM_CODES = Object.keys(COGC_PROGRAM_LABELS);

export function programLabel(code: string): string {
  return COGC_PROGRAM_LABELS[code] ?? code;
}

/** 空闲地块（总 - 已用），搜索结果里最常看的一列。 */
export function freePlots(planet: SearchPlanet): number {
  return Math.max(0, planet.plotsTotal - planet.plotsUsed);
}
