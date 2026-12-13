import { jsPDF } from 'jspdf'
import html2canvas from 'html2canvas'

export function slugifyFilename(title, fallback = 'chart') {
  const cleaned = String(title || fallback)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned || fallback
}

export function escapeCsvCell(val) {
  if (val === null || val === undefined) return ''
  const str = String(val)
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

export function buildCsvContent(rows = [], columns = null) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return ''
  }
  const cols = Array.isArray(columns) && columns.length > 0 ? columns : Object.keys(rows[0] || {})
  const headerLine = cols.map(escapeCsvCell).join(',')
  const bodyLines = rows.map((row) => cols.map((c) => escapeCsvCell(row?.[c])).join(','))
  return [headerLine, ...bodyLines].join('\r\n')
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function exportChartToCsv({ title, data, xKey, series = [] }) {
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('No chart data available to export as CSV.')
  }
  const preferredCols = []
  if (xKey) preferredCols.push(xKey)
  for (const s of series) {
    if (s?.dataKey && !preferredCols.includes(s.dataKey)) preferredCols.push(s.dataKey)
  }
  for (const k of Object.keys(data[0] || {})) {
    if (!preferredCols.includes(k)) preferredCols.push(k)
  }

  const csvBody = buildCsvContent(data, preferredCols)
  // Include UTF-8 BOM so Excel opens Unicode text properly
  const blob = new Blob(['\uFEFF' + csvBody], { type: 'text/csv;charset=utf-8;' })
  const filename = `${slugifyFilename(title, 'chart_data')}.csv`
  downloadBlob(blob, filename)
  return filename
}

function getCanvasBgColor() {
  try {
    const isCream = document.documentElement.classList.contains('theme-cream')
    return isCream ? '#f5f0e6' : '#141414'
  } catch {
    return '#141414'
  }
}

export async function exportChartToPng({ element, title }) {
  if (!element) {
    throw new Error('Chart container element not ready for PNG capture.')
  }

  const canvas = await html2canvas(element, {
    scale: 2,
    backgroundColor: getCanvasBgColor(),
    useCORS: true,
    logging: false,
    ignoreElements: (el) => el.getAttribute?.('data-export-ignore') === 'true'
  })

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas PNG conversion failed'))), 'image/png')
  })

  const filename = `${slugifyFilename(title, 'chart')}.png`
  downloadBlob(blob, filename)
  return filename
}

function formatKpiNumber(val, format) {
  const num = Number(val)
  if (!Number.isFinite(num)) return '—'
  if (format === 'currency') {
    return `$${num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
  }
  if (format === 'percent') {
    return `${num.toFixed(1)}%`
  }
  return num.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

export async function exportExecutivePdf({
  workspaceName = 'DBSense Business',
  datasetName = 'Business Dataset',
  periodLabel = 'All Dates',
  activeFilters = {},
  kpis = [],
  chartNodes = [],
  insights = [],
  sourceLabel = 'Workspace SQLite'
}) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 40
  const contentWidth = pageWidth - margin * 2
  let y = margin

  const nowStr = new Date().toLocaleString()

  const addPageHeader = (isFirstPage = false) => {
    if (!isFirstPage) {
      doc.setFontSize(8)
      doc.setTextColor(120, 120, 130)
      doc.text(`${workspaceName} — Executive Intelligence Report`, margin, 24)
      doc.text(nowStr, pageWidth - margin, 24, { align: 'right' })
      doc.setDrawColor(230, 230, 235)
      doc.line(margin, 30, pageWidth - margin, 30)
      y = 46
    }
  }

  const ensureSpace = (neededPt) => {
    if (y + neededPt > pageHeight - 45) {
      doc.addPage()
      addPageHeader(false)
    }
  }

  // Cover / Header Banner
  doc.setFillColor(20, 20, 24)
  doc.roundedRect(margin, y, contentWidth, 86, 6, 6, 'F')
  doc.setFillColor(229, 9, 20)
  doc.rect(margin, y, 5, 86, 'F')

  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.text('DBSense Business — Executive Report', margin + 18, y + 28)

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(205, 210, 220)
  doc.text(`Dataset / Source: ${datasetName} (${sourceLabel})`, margin + 18, y + 48)
  doc.text(`Reporting Period: ${periodLabel}   |   Generated: ${nowStr}`, margin + 18, y + 66)
  y += 102

  // Active Filters Summary Box
  const dimEntries = Object.entries(activeFilters?.dimensions || {}).filter(
    ([, vals]) => Array.isArray(vals) && vals.length > 0
  )
  const filterSummaryParts = [
    `Date Preset: ${activeFilters?.preset || 'all'}`,
    activeFilters?.startDate ? `Start: ${activeFilters.startDate}` : null,
    activeFilters?.endDate ? `End: ${activeFilters.endDate}` : null,
    ...dimEntries.map(([col, vals]) => `${col}: ${vals.join(', ')}`)
  ].filter(Boolean)

  doc.setFillColor(246, 247, 250)
  doc.roundedRect(margin, y, contentWidth, 34, 4, 4, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9)
  doc.setTextColor(55, 65, 81)
  doc.text('Active Filters:', margin + 10, y + 14)
  doc.setFont('helvetica', 'normal')
  const filterLine = doc.splitTextToSize(filterSummaryParts.join('  •  ') || 'None (Full Dataset)', contentWidth - 85)
  doc.text(filterLine[0] || 'None', margin + 78, y + 14)
  if (filterLine[1]) doc.text(filterLine[1], margin + 10, y + 26)
  y += 50

  // KPI Section
  if (kpis.length > 0) {
    ensureSpace(120)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(13)
    doc.setTextColor(17, 24, 39)
    doc.text('Key Performance Indicators & Period Comparisons', margin, y)
    y += 14

    const cardWidth = (contentWidth - 12) / 2
    for (let i = 0; i < kpis.length; i += 2) {
      ensureSpace(78)
      const pair = [kpis[i], kpis[i + 1]].filter(Boolean)
      pair.forEach((kpi, colIdx) => {
        const x = margin + colIdx * (cardWidth + 12)
        doc.setDrawColor(220, 224, 230)
        doc.setFillColor(255, 255, 255)
        doc.roundedRect(x, y, cardWidth, 66, 4, 4, 'FD')

        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8.5)
        doc.setTextColor(107, 114, 128)
        doc.text(String(kpi.label || '').slice(0, 42), x + 10, y + 16)

        doc.setFont('helvetica', 'bold')
        doc.setFontSize(15)
        doc.setTextColor(17, 24, 39)
        doc.text(formatKpiNumber(kpi.value, kpi.format), x + 10, y + 36)

        const cmp = kpi.primaryComparison || kpi.momComparison || kpi.yoyComparison
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8)
        if (cmp?.direction === 'up') doc.setTextColor(22, 163, 74)
        else if (cmp?.direction === 'down') doc.setTextColor(220, 38, 38)
        else doc.setTextColor(107, 114, 128)
        const cmpText = cmp?.label || 'No comparison data available'
        doc.text(String(cmpText).slice(0, 48), x + 10, y + 53)
      })
      y += 76
    }
  }

  // Charts Section
  if (chartNodes.length > 0) {
    ensureSpace(40)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(13)
    doc.setTextColor(17, 24, 39)
    doc.text('Visual Analytics & Pinned Views', margin, y)
    y += 14

    for (const item of chartNodes) {
      if (!item?.element) continue
      try {
        const canvas = await html2canvas(item.element, {
          scale: 2,
          backgroundColor: getCanvasBgColor(),
          useCORS: true,
          logging: false,
          ignoreElements: (el) => el.getAttribute?.('data-export-ignore') === 'true'
        })
        const imgData = canvas.toDataURL('image/jpeg', 0.92)
        const imgW = contentWidth
        const imgH = Math.min(240, (canvas.height * imgW) / Math.max(1, canvas.width))

        ensureSpace(imgH + 34)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(10.5)
        doc.setTextColor(31, 41, 55)
        doc.text(String(item.title || 'Chart'), margin, y + 10)
        y += 16
        doc.addImage(imgData, 'JPEG', margin, y, imgW, imgH)
        y += imgH + 18
      } catch (err) {
        console.warn('PDF chart capture skipped:', err.message)
      }
    }
  }

  // Analytical Findings Section
  if (Array.isArray(insights) && insights.length > 0) {
    ensureSpace(80)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(13)
    doc.setTextColor(17, 24, 39)
    doc.text('Key Analytical Findings', margin, y)
    y += 16

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9.5)
    for (const ins of insights.slice(0, 8)) {
      const text = typeof ins === 'string' ? ins : `${ins.title || 'Finding'}: ${ins.description || ins.summary || ''}`
      const wrapped = doc.splitTextToSize(`• ${text}`, contentWidth - 10)
      ensureSpace(wrapped.length * 13 + 8)
      doc.setTextColor(55, 65, 81)
      doc.text(wrapped, margin + 4, y)
      y += wrapped.length * 13 + 6
    }
  }

  // Page numbers on every footer
  const pageCount = doc.getNumberOfPages()
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(130, 130, 140)
    doc.text(
      `DBSense Business Intelligence  •  Confidential Executive Summary`,
      margin,
      pageHeight - 20
    )
    doc.text(`Page ${p} of ${pageCount}`, pageWidth - margin, pageHeight - 20, { align: 'right' })
  }

  const filename = `${slugifyFilename(datasetName, 'dbsense')}_executive_report.pdf`
  doc.save(filename)
  return filename
}
