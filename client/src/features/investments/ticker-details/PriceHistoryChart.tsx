import React, { useEffect, useRef, useState } from 'react';
import { useInvestmentPriceHistory } from '@/hooks/useInvestments';
import { formatCurrency, formatDate } from '@/lib/format';

export function PriceHistoryChart({ investmentId }: { investmentId: string }): React.JSX.Element {
  const ranges = ['1D', '5D', '1M', '6M', 'YTD', '1Y', '5Y', 'Max'] as const;
  const [range, setRange] = useState<(typeof ranges)[number]>('1Y');
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [width, setWidth] = useState(760);
  const chartRef = useRef<SVGSVGElement | null>(null);
  const { data = [], isLoading, isError } = useInvestmentPriceHistory(investmentId, range);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(280, Math.round(entry.contentRect.width)));
    });
    observer.observe(chart);
    return () => { observer.disconnect(); };
  }, []);

  const points = data.filter((point) => Number.isFinite(point.price));
  const height = 230;
  const plot = { left: 44, right: width - 12, top: 12, bottom: 196 };
  const prices = points.map((point) => point.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min || Math.abs(max) * 0.05 || 1;
  const chartMin = min - span * 0.08;
  const chartMax = max + span * 0.08;
  const coordinates = points.map((point, index) => ({
    x: plot.left + (index / Math.max(points.length - 1, 1)) * (plot.right - plot.left),
    y: plot.bottom - ((point.price - chartMin) / (chartMax - chartMin)) * (plot.bottom - plot.top),
  }));
  const line = coordinates
    .map((point, index) => `${index === 0 ? 'M' : 'L'} ${String(point.x)} ${String(point.y)}`)
    .join(' ');
  const firstCoordinate = coordinates[0];
  const lastCoordinate = coordinates[coordinates.length - 1];
  const area =
    firstCoordinate && lastCoordinate
      ? `${line} L ${String(lastCoordinate.x)} ${String(plot.bottom)} L ${String(firstCoordinate.x)} ${String(plot.bottom)} Z`
      : '';
  const dateOptions: Intl.DateTimeFormatOptions =
    range === '1D' || range === '5D'
      ? { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }
      : { day: '2-digit', month: 'short', year: 'numeric' };
  const selectedPoint = selectedIndex === null ? null : points[selectedIndex];
  const selectedCoordinate = selectedIndex === null ? null : coordinates[selectedIndex];

  const selectNearestPoint = (clientX: number, bounds: DOMRect): void => {
    if (points.length === 0 || bounds.width === 0) return;
    const chartX = ((clientX - bounds.left) / bounds.width) * width;
    const ratio = Math.min(1, Math.max(0, (chartX - plot.left) / (plot.right - plot.left)));
    setSelectedIndex(Math.round(ratio * (points.length - 1)));
  };

  const firstPoint = points[0];
  const midPoint = points[Math.floor(points.length / 2)];
  const lastPoint = points[points.length - 1];
  const yTicks = Array.from(
    { length: 5 },
    (_, index) => chartMin + ((chartMax - chartMin) * index) / 4,
  );

  return (
    <section className="overflow-hidden rounded-lg bg-[#202228] text-white" aria-label="Price history">
      <div className="flex overflow-x-auto border-b border-white/10 px-2">
        {ranges.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => {
              setRange(item);
              setSelectedIndex(null);
            }}
            className={`relative min-w-12 flex-1 px-2 py-3 text-xs font-medium transition-colors hover:text-white ${range === item ? 'text-white' : 'text-slate-400'}`}
            aria-pressed={range === item}
          >
            {item}
            {range === item && (
              <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-blue-400" />
            )}
          </button>
        ))}
      </div>
      {isLoading ? (
        <p className="py-12 text-center text-sm text-slate-400">Loading price history…</p>
      ) : isError ? (
        <p className="py-12 text-center text-sm text-slate-400">Could not load price history.</p>
      ) : !firstPoint || !midPoint || !lastPoint ? (
        <p className="py-12 text-center text-sm text-slate-400">No price history available.</p>
      ) : (
        <>
          <svg
            ref={chartRef}
            viewBox={`0 0 ${String(width)} ${String(height)}`}
            className="h-56 w-full touch-none"
            role="img"
            aria-label={`${range} price chart from ${formatDate(firstPoint.date, 'pt', dateOptions)} to ${formatDate(lastPoint.date, 'pt', dateOptions)}`}
            onPointerMove={(event) => { selectNearestPoint(event.clientX, event.currentTarget.getBoundingClientRect()); }
            }
            onPointerDown={(event) => { selectNearestPoint(event.clientX, event.currentTarget.getBoundingClientRect()); }
            }
            onPointerLeave={(event) => {
              if (event.pointerType !== 'touch') setSelectedIndex(null);
            }}
          >
            <defs>
              <linearGradient id={`price-area-${investmentId}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="#78c995" stopOpacity="0.2" />
                <stop offset="100%" stopColor="#78c995" stopOpacity="0" />
              </linearGradient>
            </defs>
            {yTicks.map((tick, index) => {
              const y = plot.bottom - (index / 4) * (plot.bottom - plot.top);
              return (
                <g key={tick}>
                  <line x1={plot.left} x2={plot.right} y1={y} y2={y} stroke="white" strokeOpacity="0.1" />
                  <text x="4" y={y + 4} fill="#a1a1aa" fontSize="12">
                    {tick.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}
                  </text>
                </g>
              );
            })}
            <path d={area} fill={`url(#price-area-${investmentId})`} />
            <path d={line} fill="none" stroke="#78c995" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
            {selectedCoordinate && selectedPoint && (
              <g pointerEvents="none">
                <line
                  x1={selectedCoordinate.x}
                  x2={selectedCoordinate.x}
                  y1={plot.top}
                  y2={plot.bottom}
                  stroke="white"
                  strokeOpacity="0.35"
                  strokeDasharray="3 4"
                />
                <circle
                  cx={selectedCoordinate.x}
                  cy={selectedCoordinate.y}
                  r="5"
                  fill="#78c995"
                  stroke="#202228"
                  strokeWidth="2"
                />
                <g transform={`translate(${String(Math.min(width - 172, Math.max(plot.left, selectedCoordinate.x - 86)))}, 16)`}>
                  <rect width="168" height="34" rx="4" fill="#15161a" fillOpacity="0.96" />
                  <text x="8" y="14" fill="white" fontSize="12" fontWeight="600">
                    {formatCurrency(selectedPoint.price, 'pt')}
                  </text>
                  <text x="8" y="28" fill="#a1a1aa" fontSize="10">
                    {formatDate(selectedPoint.date, 'pt', dateOptions)}
                  </text>
                </g>
              </g>
            )}
          </svg>
          {selectedPoint && (
            <p className="sr-only" aria-live="polite">
              {formatCurrency(selectedPoint.price, 'pt')} on {formatDate(selectedPoint.date, 'pt', dateOptions)}
            </p>
          )}
          <div className="flex justify-between px-12 pb-2 text-xs text-slate-400">
            <span>{formatDate(firstPoint.date, 'pt', { month: 'short' })}</span>
            <span>{formatDate(midPoint.date, 'pt', { month: 'short', year: 'numeric' })}</span>
            <span>{formatDate(lastPoint.date, 'pt', { month: 'short' })}</span>
          </div>
        </>
      )}
    </section>
  );
}
