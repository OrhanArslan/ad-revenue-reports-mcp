import { apiRequest } from "./api.js";

export type ReportKind = "networkReport" | "mediationReport";
export type FlatRow = Record<string, string | number>;

// Metrics the API reports in micros of the account currency (6500000 = 6.50)
const MICROS_METRICS = new Set(["ESTIMATED_EARNINGS", "IMPRESSION_RPM", "OBSERVED_ECPM"]);

interface MetricValue { microsValue?: string; integerValue?: string; doubleValue?: number }
interface ReportStreamItem {
  header?: { localizationSettings?: { currencyCode?: string } };
  row?: {
    dimensionValues?: Record<string, { value?: string; displayLabel?: string }>;
    metricValues?: Record<string, MetricValue>;
  };
  footer?: { matchingRowCount?: string };
}

export interface ReportQuery {
  account: string;
  start: string;
  end: string;
  dimensions: string[];
  metrics: string[];
  filters?: { dimension: string; values: string[] }[];
  sortBy?: string;
  sortOrder?: string;
  maxRows: number;
  currencyCode?: string;
  /** Names of the dimension enum for this report kind, to tell a dimension sort from a metric sort */
  dimensionNames: readonly string[];
}

export interface ReportResult {
  currency: string;
  total: number;
  rows: FlatRow[];
}

function flattenRow(row: NonNullable<ReportStreamItem["row"]>): FlatRow {
  const out: FlatRow = {};
  for (const [name, dim] of Object.entries(row.dimensionValues ?? {})) {
    const label = dim.displayLabel && dim.displayLabel !== dim.value ? ` (${dim.displayLabel})` : "";
    out[name] = `${dim.value ?? ""}${label}`;
  }
  for (const [name, metric] of Object.entries(row.metricValues ?? {})) {
    if (metric.microsValue !== undefined) {
      const micros = Number(metric.microsValue);
      out[name] = MICROS_METRICS.has(name) ? Math.round(micros) / 1_000_000 : micros;
    } else if (metric.integerValue !== undefined) out[name] = Number(metric.integerValue);
    else if (metric.doubleValue !== undefined) out[name] = metric.doubleValue;
    else out[name] = 0;
  }
  return out;
}

function toDate(value: string): { year: number; month: number; day: number } {
  const [year, month, day] = value.split("-").map(Number);
  return { year, month, day };
}

export async function fetchReport(kind: ReportKind, query: ReportQuery, signal: AbortSignal): Promise<ReportResult> {
  const reportSpec = {
    dateRange: { startDate: toDate(query.start), endDate: toDate(query.end) },
    dimensions: query.dimensions,
    metrics: query.metrics,
    dimensionFilters: (query.filters ?? []).map(f => ({ dimension: f.dimension, matchesAny: { values: f.values } })),
    sortConditions: query.sortBy
      ? [{
          order: query.sortOrder ?? "DESCENDING",
          ...(query.dimensionNames.includes(query.sortBy) ? { dimension: query.sortBy } : { metric: query.sortBy })
        }]
      : [],
    maxReportRows: query.maxRows,
    ...(query.currencyCode ? { localizationSettings: { currencyCode: query.currencyCode } } : {})
  };
  const stream = await apiRequest<ReportStreamItem[]>("POST", `${query.account}/${kind}:generate`, {
    body: { reportSpec },
    signal
  });
  const header = stream.find(item => item.header)?.header;
  const footer = stream.find(item => item.footer)?.footer;
  const rows = stream.flatMap(item => (item.row ? [flattenRow(item.row)] : []));
  return {
    currency: header?.localizationSettings?.currencyCode ?? query.currencyCode ?? "account currency",
    total: Number(footer?.matchingRowCount ?? rows.length),
    rows
  };
}

export function markdownTable(rows: FlatRow[]): string {
  if (rows.length === 0) return "_No rows._";
  const columns = Object.keys(rows[0]);
  const lines = [`| ${columns.join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`];
  for (const row of rows) lines.push(`| ${columns.map(c => String(row[c] ?? "")).join(" | ")} |`);
  return lines.join("\n");
}
