'use client'

import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  LabelList,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts'

interface Purchase {
  name: string
  amount: number
}

interface DayRow {
  date: string
  revenue: number
  newRevenue: number
  repeatRevenue: number
  newPurchases: Purchase[]
  repeatPurchases: Purchase[]
  spend: number
  clicks: number
}

const NEW_COLOR = '#6366f1'
const REPEAT_COLOR = '#10b981'

// When a day has multiple purchases of the same type, each segment gets a
// different shade of the series color so the individual bars stay visually
// distinguishable within the stack. Cycles if a day has more purchases than shades.
const NEW_SHADES = ['#a5b4fc', '#818cf8', '#c7d2fe', '#c4b5fd']
const REPEAT_SHADES = ['#6ee7b7', '#34d399', '#86efac', '#a7f3d0']

const LEGEND_PAYLOAD = [
  { value: 'New Revenue', type: 'square' as const, color: NEW_COLOR },
  { value: 'Returning Revenue', type: 'square' as const, color: REPEAT_COLOR },
  { value: 'Ad Spend', type: 'square' as const, color: '#fbbf24' },
]

// Rough average glyph width as a fraction of font-size, for this sans-serif font.
const CHAR_WIDTH_RATIO = 0.6
const LABEL_FONT_MAX = 9
const LABEL_FONT_MIN = 6
const LABEL_PADDING = 3 // gap between the segment's edge and the first letter

function truncateToChars(name: string, maxChars: number) {
  if (maxChars <= 0) return ''
  if (name.length <= maxChars) return name
  if (maxChars === 1) return name.slice(0, 1)
  return name.slice(0, maxChars - 1) + '…'
}

function SegmentLabel(props: { x?: number; y?: number; width?: number; height?: number; value?: string | number }) {
  const { x, y, width, height, value } = props
  if (!value || x == null || y == null || width == null || height == null) return null
  if (height < 8 || width < 2) return null // segment too small to house any legible label

  let name = String(value)
  // Leave a small gap between the segment's edge and the first letter.
  const availableHeight = Math.max(0, height - LABEL_PADDING)
  if (availableHeight < 4) return null

  // Shrink the font so the (rotated) text length fits within the available height,
  // capped only by a max readable size — not by the bar's width, since the label
  // is rotated and its "thickness" is the font size, which can bleed slightly past
  // a narrow column (e.g. at 90-day zoom) rather than disappear entirely.
  let fontSize = Math.min(LABEL_FONT_MAX, availableHeight / (name.length * CHAR_WIDTH_RATIO))
  if (fontSize < LABEL_FONT_MIN) {
    // Can't fit the full name even at the smallest readable size — truncate instead.
    fontSize = LABEL_FONT_MIN
    const maxChars = Math.max(1, Math.floor(availableHeight / (fontSize * CHAR_WIDTH_RATIO)))
    name = truncateToChars(name, maxChars)
  }
  if (!name) return null

  const cx = x + width / 2
  const cy = y + height / 2
  // Anchor the text to the bottom edge of the segment (left-indented, not centered)
  // so it grows upward from a fixed edge instead of overflowing both ends when short.
  // The padding nudges the start inward, away from the edge.
  const startX = cx - height / 2 + LABEL_PADDING

  return (
    <text
      x={startX}
      y={cy}
      textAnchor="start"
      dominantBaseline="middle"
      fontSize={fontSize}
      fill="#000000"
      transform={`rotate(-90 ${cx} ${cy})`}
    >
      {name}
    </text>
  )
}

interface Creative {
  adId: string
  adName: string
  clicks: number
  primaryText: string | null
  mediaUrl: string | null
}

function formatDate(dateStr: string) {
  const [, m, d] = dateStr.split('-')
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  return `${months[parseInt(m) - 1]} ${parseInt(d)}`
}

function formatCurrency(value: number) {
  return '$' + value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
}

function CreativesModal({ date, onClose }: { date: string; onClose: () => void }) {
  const [creatives, setCreatives] = useState<Creative[] | null>(null)
  const [loading, setLoading] = useState(true)
  const overlayRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    fetch(`/api/creatives?date=${date}`)
      .then((r) => r.json())
      .then((data) => setCreatives(Array.isArray(data) ? data : []))
      .catch(() => setCreatives([]))
      .finally(() => setLoading(false))
  }, [date])

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onMouseDown={(e) => { if (e.target === overlayRef.current) onClose() }}
    >
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg mx-4 p-6 relative max-h-[90vh] overflow-y-auto">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-gray-400 hover:text-gray-600 text-xl leading-none"
        >
          ×
        </button>
        <h3 className="text-sm font-semibold text-gray-700 mb-1">Top 2 creatives by clicks</h3>
        <p className="text-xs text-gray-400 mb-4">{formatDate(date)}</p>

        {loading && (
          <div className="space-y-4">
            {[0, 1].map((i) => (
              <div key={i} className="animate-pulse space-y-2">
                <div className="h-3 bg-gray-200 rounded w-1/3" />
                <div className="h-40 bg-gray-100 rounded" />
                <div className="h-3 bg-gray-200 rounded w-full" />
                <div className="h-3 bg-gray-200 rounded w-3/4" />
              </div>
            ))}
          </div>
        )}

        {!loading && (!creatives || creatives.length === 0) && (
          <p className="text-sm text-gray-400 text-center py-6">No creatives with clicks found for this day.</p>
        )}

        {!loading && creatives && creatives.length > 0 && (
          <div className="space-y-5">
            {creatives.map((c, i) => (
              <div key={c.adId} className="border border-gray-100 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-gray-500">#{i + 1} {c.adName}</span>
                  <span className="text-xs text-indigo-600 font-semibold">{c.clicks.toLocaleString()} clicks</span>
                </div>
                {c.mediaUrl && (
                  <img
                    src={c.mediaUrl}
                    alt="Ad creative"
                    className="w-full rounded-lg object-cover max-h-56"
                  />
                )}
                {c.primaryText && (
                  <p className="text-sm text-gray-700 leading-relaxed" style={{
                    display: '-webkit-box',
                    WebkitLineClamp: 5,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                  }}>{c.primaryText}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function CustomTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean
  payload?: { value: number; name: string; payload: DayRow }[]
  label?: string
}) {
  if (!active || !payload || !payload.length) return null
  const row = payload[0]?.payload
  if (!row) return null
  const hasClicks = (row.clicks ?? 0) > 0
  const totalRevenue = (row.newRevenue ?? 0) + (row.repeatRevenue ?? 0)

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-3 text-[13px]" style={{ minWidth: 210 }}>
      <p className="font-medium text-gray-700 mb-2">{label ? formatDate(String(label)) : ''}</p>

      <div className="flex justify-between gap-4 text-gray-600">
        <span>Ad Spend</span>
        <span className="font-medium">{formatCurrency(row.spend)}</span>
      </div>

      {row.repeatPurchases.length > 0 && (
        <div className="mt-2">
          <div className="flex justify-between gap-4 text-emerald-700">
            <span>Returning Revenue</span>
            <span className="font-medium">{formatCurrency(row.repeatRevenue)}</span>
          </div>
          {row.repeatPurchases.map((p, i) => (
            <div key={i} className="flex justify-between gap-4 text-gray-500 text-[12px] pl-2">
              <span>{p.name}</span>
              <span>{formatCurrency(p.amount)}</span>
            </div>
          ))}
        </div>
      )}

      {row.newPurchases.length > 0 && (
        <div className="mt-2">
          <div className="flex justify-between gap-4 text-indigo-700">
            <span>New Revenue</span>
            <span className="font-medium">{formatCurrency(row.newRevenue)}</span>
          </div>
          {row.newPurchases.map((p, i) => (
            <div key={i} className="flex justify-between gap-4 text-gray-500 text-[12px] pl-2">
              <span>{p.name}</span>
              <span>{formatCurrency(p.amount)}</span>
            </div>
          ))}
        </div>
      )}

      <div className="flex justify-between gap-4 text-gray-700 mt-2 pt-1 border-t border-gray-100">
        <span>Total Revenue</span>
        <span className="font-semibold">{formatCurrency(totalRevenue)}</span>
      </div>
      {hasClicks && (
        <p className="mt-2 text-[11px] text-indigo-500">Click the yellow bar for the top 2 creatives</p>
      )}
    </div>
  )
}

export default function Chart({ data }: { data: DayRow[] }) {
  const [modalDate, setModalDate] = useState<string | null>(null)

  const handleChartClick = useCallback((chartData: { activePayload?: { payload: DayRow }[] } | null) => {
    if (!chartData?.activePayload?.length) return
    const row = chartData.activePayload[0].payload
    if ((row.clicks ?? 0) > 0) {
      setModalDate(row.date)
    }
  }, [])

  // Each day's new/returning revenue may come from multiple purchases. Spread
  // them into per-purchase dataKeys (new_0, new_1, ... / repeat_0, repeat_1, ...)
  // so every purchase renders as its own stacked segment with its own name label,
  // instead of collapsing into a single bar per day.
  const maxNew = useMemo(() => Math.max(0, ...data.map((d) => d.newPurchases.length)), [data])
  const maxRepeat = useMemo(() => Math.max(0, ...data.map((d) => d.repeatPurchases.length)), [data])

  const chartData = useMemo(() => {
    return data.map((row) => {
      const extra: Record<string, number | string> = {}
      for (let i = 0; i < maxRepeat; i++) {
        const p = row.repeatPurchases[i]
        extra[`repeat_${i}`] = p?.amount ?? 0
        if (p) extra[`repeat_${i}_name`] = p.name
      }
      for (let i = 0; i < maxNew; i++) {
        const p = row.newPurchases[i]
        extra[`new_${i}`] = p?.amount ?? 0
        if (p) extra[`new_${i}_name`] = p.name
      }
      return { ...row, ...extra }
    })
  }, [data, maxNew, maxRepeat])

  if (!data.length) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-400 text-sm">
        No data for this period
      </div>
    )
  }

  return (
    <>
      <ResponsiveContainer width="100%" height={300}>
        <ComposedChart
          data={chartData}
          margin={{ top: 4, right: 16, left: 0, bottom: 0 }}
          onClick={handleChartClick}
          style={{ cursor: 'pointer' }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
          <XAxis
            dataKey="date"
            tickFormatter={formatDate}
            tick={{ fontSize: 12, fill: '#6b7280' }}
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
          />
          <YAxis
            tickFormatter={formatCurrency}
            tick={{ fontSize: 12, fill: '#6b7280' }}
            tickLine={false}
            axisLine={false}
            width={72}
          />
          <Tooltip content={<CustomTooltip />} />
          <Legend payload={LEGEND_PAYLOAD} wrapperStyle={{ fontSize: 13 }} />
          <Bar dataKey="spend" stackId="spend" fill="#fbbf24" opacity={0.8} radius={[3, 3, 0, 0]} name="spend" />
          {Array.from({ length: maxRepeat }).map((_, i) => (
            <Bar key={`repeat_${i}`} dataKey={`repeat_${i}`} stackId="rev" fill={REPEAT_SHADES[i % REPEAT_SHADES.length]} isAnimationActive={false}>
              <LabelList dataKey={`repeat_${i}_name`} content={<SegmentLabel />} />
            </Bar>
          ))}
          {Array.from({ length: maxNew }).map((_, i) => (
            <Bar
              key={`new_${i}`}
              dataKey={`new_${i}`}
              stackId="rev"
              fill={NEW_SHADES[i % NEW_SHADES.length]}
              radius={i === maxNew - 1 ? [3, 3, 0, 0] : undefined}
              isAnimationActive={false}
            >
              <LabelList dataKey={`new_${i}_name`} content={<SegmentLabel />} />
            </Bar>
          ))}
        </ComposedChart>
      </ResponsiveContainer>

      {modalDate && (
        <CreativesModal date={modalDate} onClose={() => setModalDate(null)} />
      )}
    </>
  )
}
