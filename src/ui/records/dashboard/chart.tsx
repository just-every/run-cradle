import { useEffect, useRef } from 'react'
import type { DashboardConfiguration } from './configuration'
import type { DashboardSnapshot } from './read-dashboard'

type ChartType = DashboardConfiguration['chart']
type Point = { label: string; value: number; position?: number }
const color = (index: number) => `hsl(${(index * 137.5 + 162) % 360} 51% 36%)`

export function ChartPicture({ type, groups }: { type: ChartType; groups: NonNullable<DashboardSnapshot['chart']> }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const values = groups.flatMap(({ group, result }) => result.value.available && result.records.length
    ? [{ label: group.label, position: group.position, total: result.value.value }]
    : [])
  const currencies = new Set(values.map(point => point.total.includes(' ') ? point.total.split(' ')[0] : ''))
  const points = values.map(({ label, position, total }) => ({ label, position, value: Number(total.split(' ').at(-1)) }))
  const plottable = type === 'Scatter' ? points.filter(point => point.position !== undefined) : points
  const reason = groups.some(({ result }) => !result.value.available && !result.noValues) ? 'At least one group total is unavailable. See the group results below.'
    : plottable.length > 24 ? 'Narrow the filters or choose a field with 24 or fewer groups to plot them.'
    : currencies.size > 1 ? 'Choose records in a single currency to plot their totals.'
    : !plottable.length ? 'There are no values to plot.'
    : type === 'Pie' && (plottable.some(point => point.value < 0) || !plottable.some(point => point.value > 0)) ? 'A pie chart needs nonnegative values and a positive total.'
    : ''

  useEffect(() => {
    const node = canvas.current
    if (!node) return
    const context = node.getContext('2d')
    if (!context) return
    const draw = () => {
      const { width, height } = node.getBoundingClientRect()
      if (!width || !height) return
      const scale = window.devicePixelRatio
      node.width = Math.round(width * scale)
      node.height = Math.round(height * scale)
      context.scale(scale, scale)
      context.font = getComputedStyle(node).font
      context.fillStyle = getComputedStyle(node).color
      if (type === 'Pie') drawPie(context, plottable, width, height)
      else drawAxes(context, type, plottable, width, height)
    }
    const resize = new ResizeObserver(draw)
    resize.observe(node)
    draw()
    return () => resize.disconnect()
  }, [type, plottable])

  if (reason) return <p>{reason}</p>
  return <>
    <canvas ref={canvas} className="cr-dashboard-chart" aria-hidden="true" />
    {type === 'Pie' && <ul className="cr-dashboard-key" aria-label="Slice colors">{plottable.map((point, index) => <li key={index}><span style={{ background: color(index) }} />{point.label}</li>)}</ul>}
    {type === 'Scatter' && plottable.length < points.length && <p>Groups without an X value are listed below.</p>}
  </>
}

function drawPie(context: CanvasRenderingContext2D, points: Point[], width: number, height: number) {
  const total = points.reduce((sum, point) => sum + point.value, 0)
  const radius = Math.min(width, height) / 2 - 8
  if (radius <= 0) return
  let start = -Math.PI / 2
  for (const [index, point] of points.entries()) {
    const end = start + (point.value / total) * 2 * Math.PI
    context.beginPath()
    context.moveTo(width / 2, height / 2)
    context.arc(width / 2, height / 2, radius, start, end)
    context.closePath()
    context.fillStyle = color(index)
    context.fill()
    start = end
  }
}

function drawAxes(context: CanvasRenderingContext2D, type: Exclude<ChartType, 'Pie'>, points: Point[], width: number, height: number) {
  const tickFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 })
  const values = points.map(point => point.value), min = Math.min(0, ...values), max = Math.max(0, ...values)
  const bottom = height - 28, top = 14, right = width - 16
  const left = Math.ceil(Math.max(context.measureText(tickFormat.format(min)).width, context.measureText(tickFormat.format(max)).width)) + 16
  if (right <= left) return
  const y = (value: number) => bottom - (bottom - top) * (value - min) / (max - min || 1)
  const plotWidth = right - left, interval = plotWidth / points.length
  const xMin = points[0]?.position ?? 0, xMax = points.at(-1)?.position ?? 0
  const x = (point: Point, index: number) => type === 'Scatter' && xMax !== xMin
    ? left + 6 + (plotWidth - 12) * ((point.position! - xMin) / (xMax - xMin))
    : left + interval * (index + 0.5)

  context.textAlign = 'right'
  context.textBaseline = 'middle'
  for (const tick of new Set([min, (min + max) / 2, max, 0])) {
    context.fillText(tickFormat.format(tick), left - 8, y(tick))
    context.strokeStyle = tick === 0 ? '#7a8e86' : '#cedad4'
    context.beginPath()
    context.moveTo(left, y(tick))
    context.lineTo(right, y(tick))
    context.stroke()
  }
  context.textAlign = 'center'
  const tickStep = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor(plotWidth / 90))))
  for (let index = 0; index < points.length; index += tickStep) {
    const point = points[index]!
    const label = point.label.length > 14 ? point.label.slice(0, 13) + '…' : point.label
    const labelWidth = context.measureText(label).width
    context.fillText(label, Math.min(width - labelWidth / 2, Math.max(labelWidth / 2, x(point, index))), height - 10)
  }

  context.fillStyle = context.strokeStyle = color(0)
  if (type === 'Bar') {
    const bar = Math.min(44, interval * 0.65)
    points.forEach((point, index) => context.fillRect(x(point, index) - bar / 2, Math.min(y(0), y(point.value)), bar, Math.max(1, Math.abs(y(0) - y(point.value)))))
    return
  }
  if (type === 'Line' || type === 'Area') {
    context.beginPath()
    const first = points[0]!, last = points.at(-1)!
    context.moveTo(x(first, 0), y(type === 'Area' ? 0 : first.value))
    points.forEach((point, index) => context.lineTo(x(point, index), y(point.value)))
    if (type === 'Area') {
      context.lineTo(x(last, points.length - 1), y(0))
      context.closePath()
      context.globalAlpha = 0.25
      context.fill()
      context.globalAlpha = 1
    }
    context.lineWidth = 2
    context.stroke()
  }
  points.forEach((point, index) => {
    context.beginPath()
    context.arc(x(point, index), y(point.value), 4, 0, 2 * Math.PI)
    context.fill()
  })
}
