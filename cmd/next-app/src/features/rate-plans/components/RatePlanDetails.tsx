import type { TariffPeriodDTO, TimePeriodWindowInput } from '@/features/rate-plans/contracts/tariff-contract';
import { TOU_PERIOD_LABELS } from '@/lib/format-utils';
import {
  chooserLabel,
  formatRate,
  rangeLabel,
  seasonDateLabel,
  sourceLabel,
  timeLabel,
  verificationLabel,
} from '@/features/rate-plans/presentation/rate-plan-presentation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/Table';

/** Who chose and who verified, separate from where the plan came from. */
function periodMetadata(period: TariffPeriodDTO): string {
  const parts = [rangeLabel(period.effectiveFrom, period.effectiveTo)];
  const chooser = chooserLabel(period.choiceKind, period.updatedBy);
  if (chooser) parts.push(chooser);
  // An AI import already says where it came from in its source badge.
  else if (period.updatedBy && period.candidateKind !== 'ai_handoff') {
    parts.push(period.updatedBy.isCurrentUser ? 'Edited by you' : period.updatedBy.email ? `Edited by ${period.updatedBy.email}` : 'Edited by former member');
  }
  const verified = verificationLabel(period.verification);
  if (verified) parts.push(verified);
  return parts.join(' · ');
}

function SourceBadge({ period }: { period: TariffPeriodDTO }) {
  const tone =
    period.source === 'manual'
      ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-200'
      : period.source === 'estimated'
        ? 'bg-orange-100 dark:bg-orange-900/30 text-orange-800 dark:text-orange-200'
        : 'bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-gray-300';
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${tone}`}>
      {sourceLabel(period.source, period.candidateKind)}
    </span>
  );
}

function SeasonTable({ season, currency }: { season: TariffPeriodDTO['seasons'][number]; currency: string }) {
  const rows: Array<{ key: string; days: string; window: TimePeriodWindowInput }> = [
    ...season.weekdayPeriods.map((window, i) => ({ key: `wd-${i}`, days: 'Mon – Fri', window })),
    ...season.weekendPeriods.map((window, i) => ({ key: `we-${i}`, days: 'Sat – Sun', window })),
  ];
  return (
    <div className="rounded-lg border border-gray-200 dark:border-slate-700 overflow-hidden">
      <div className="flex items-center justify-between bg-gray-50 dark:bg-slate-800/60 px-4 py-2 border-b border-gray-200 dark:border-slate-700">
        <span className="text-sm font-medium text-gray-900 dark:text-white">{season.name}</span>
        <span className="text-xs text-gray-600 dark:text-gray-300">{seasonDateLabel(season)}</span>
      </div>
      <Table caption={`Rate periods for ${season.name}`}>
        <TableHeader>
          <TableRow className="bg-gray-100/70 dark:bg-slate-800/40">
            <TableHead className="pl-4 text-gray-700 dark:text-gray-300">Rate Period</TableHead>
            <TableHead className="text-gray-700 dark:text-gray-300">Time</TableHead>
            <TableHead className="text-gray-700 dark:text-gray-300">Days</TableHead>
            <TableHead className="text-gray-700 dark:text-gray-300">Buy</TableHead>
            <TableHead className="pr-4 text-gray-700 dark:text-gray-300">Sell</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="divide-y divide-gray-100 dark:divide-slate-800">
          {rows.map(({ key, days, window }) => (
            <TableRow key={key}>
              <TableHead scope="row" className="pl-4">{TOU_PERIOD_LABELS[window.touName] ?? window.touName}</TableHead>
              <TableCell className="text-gray-700 dark:text-gray-300">{timeLabel(window)}</TableCell>
              <TableCell className="text-gray-700 dark:text-gray-300">{days}</TableCell>
              <TableCell className="text-red-700 dark:text-red-400">{formatRate(window.buyRate, currency)}</TableCell>
              <TableCell className="pr-4 text-green-700 dark:text-green-400">{formatRate(window.sellRate, currency)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function SeasonTables({ period, currency }: { period: TariffPeriodDTO; currency: string }) {
  return period.seasons.map(season => (
    <SeasonTable key={`${period.periodId}-${season.name}-${season.fromMonth}`} season={season} currency={currency} />
  ));
}

export function PlanCard({
  period,
  currency,
  action,
}: {
  period: TariffPeriodDTO;
  currency: string;
  action?: React.ReactNode;
}) {
  return (
    <Card className="border-gray-200 dark:border-slate-700 shadow-sm">
      <CardHeader
        className="pb-3 border-b border-gray-100 dark:border-slate-800"
        action={
          <div className="flex flex-wrap items-center gap-2">
            {period.isCurrentToday && (
              <span className="inline-flex items-center rounded-full bg-green-100 dark:bg-green-900/30 px-2.5 py-0.5 text-xs font-medium text-green-800 dark:text-green-200">
                Active today
              </span>
            )}
            <SourceBadge period={period} />
          </div>
        }
      >
        <div className="space-y-1">
          <CardTitle className="text-lg font-semibold">{period.name}</CardTitle>
          <p className="text-xs text-gray-600 dark:text-gray-300">{periodMetadata(period)}</p>
        </div>
      </CardHeader>
      <CardContent className="pt-4 space-y-4">
        <SeasonTables period={period} currency={currency} />
        {action && <div className="flex flex-wrap justify-end gap-2">{action}</div>}
      </CardContent>
    </Card>
  );
}

/** A flat comparison plan reads as one price; anything else shows its full schedule. */
function flatRate(period: TariffPeriodDTO): { buy: number; sell: number } | null {
  const windows = period.seasons.flatMap(s => [...s.weekdayPeriods, ...s.weekendPeriods]);
  if (windows.length === 0) return null;
  const { buyRate, sellRate } = windows[0];
  return windows.every(w => w.buyRate === buyRate && w.sellRate === sellRate) ? { buy: buyRate, sell: sellRate } : null;
}

export function ReferenceRow({ period, currency }: { period: TariffPeriodDTO; currency: string }) {
  const flat = flatRate(period);
  return (
    <li className="space-y-1 rounded-lg border border-gray-200 px-4 py-3 dark:border-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-gray-900 dark:text-white">{period.name}</span>
        <SourceBadge period={period} />
      </div>
      <p className="text-xs text-gray-600 dark:text-gray-300">
        {periodMetadata(period)}
      </p>
      {flat ? (
        <p className="text-sm tabular-nums text-gray-900 dark:text-gray-100">
          {formatRate(flat.buy, currency)} / kWh · Export credit {formatRate(flat.sell, currency)} / kWh
        </p>
      ) : (
        <div className="space-y-2 pt-1">
          <SeasonTables period={period} currency={currency} />
        </div>
      )}
    </li>
  );
}
