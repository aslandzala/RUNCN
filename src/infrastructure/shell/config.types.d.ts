interface RefinedPrunConfig {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  userData: any;
  userDataLoadFailed?: boolean;
  userDataLoadError?: string;
  secretsLoadFailed?: boolean;
  version: string;
  /** VWAP computed from the last 30 days of FIO daily candles, keyed by exchange|ticker. */
  vwap?: {
    timestamp: number;
    entries: {
      ExchangeCode: string;
      MaterialTicker: string;
      VWAP7D: number | null;
      Traded7D: number | null;
      VWAP30D: number | null;
      Traded30D: number | null;
    }[];
  };
  url: {
    manifest: string;
    allplanets: string;
    planetsOrbit: string;
    starMasses: string;
    starConnections: string;
    gateways?: string;
    planetEnv: string;
    stationData: string;
    stlSegments: string;
    transitSpeedTable: string;
  };
}
