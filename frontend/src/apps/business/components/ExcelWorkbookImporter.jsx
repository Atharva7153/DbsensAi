import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  FileSpreadsheet,
  UploadCloud,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Table as TableIcon,
  X
} from 'lucide-react'
import { apiPost, buildApiUrl, buildApiHeaders } from '../../../shared/lib/apiClient'
import {
  createAnalysisForDataset,
  completeAnalysis,
  saveAnalysis,
  clearAnalysis
} from '../../../shared/lib/analysisState'

const ACTIVE_CONN_KEY = 'dbsense_business_active_connection_id'
const FILTER_STORAGE_KEY = 'dbsense_business_filters'

/**
 * Reusable multi-sheet Excel (.xlsx / .xls) inspector and importer for DBSense Business.
 * Preserves existing workspace DB & analysis state throughout inspection and cancellation;
 * clears stale state and commits the new workbook ONLY after a successful import.
 */
export default function ExcelWorkbookImporter({
  initialFile = null,
  onImportSuccess = null,
  onCancel = null,
  onStatusChange = null,
  compact = false
}) {
  const [excelInspecting, setExcelInspecting] = useState(false)
  const [excelImporting, setExcelImporting] = useState(false)
  const [inspectedWorkbook, setInspectedWorkbook] = useState(null)
  const [selectedSheets, setSelectedSheets] = useState([])
  const [previewSheetName, setPreviewSheetName] = useState(null)
  const [headerOverrides, setHeaderOverrides] = useState({})
  const [replaceExisting, setReplaceExisting] = useState(true)
  const [localBanner, setLocalBanner] = useState(null)

  const lastAutoInspectedRef = useRef(null)

  const publishBanner = useCallback(
    (banner) => {
      setLocalBanner(banner)
      if (typeof onStatusChange === 'function') {
        onStatusChange(banner)
      }
    },
    [onStatusChange]
  )

  const inspectFile = useCallback(
    async (file) => {
      if (!file) return
      setExcelInspecting(true)
      publishBanner(null)
      setInspectedWorkbook(null)

      try {
        const formData = new FormData()
        formData.append('file', file)

        const headers = buildApiHeaders()
        delete headers['Content-Type']

        const resp = await fetch(buildApiUrl('/api/business/excel/inspect'), {
          method: 'POST',
          headers,
          body: formData
        })
        const data = await resp.json()
        if (!resp.ok || !data.success) {
          throw new Error(data.error || 'Failed to inspect Excel workbook.')
        }

        setInspectedWorkbook(data)
        const nonEmpty = (data.sheets || []).filter((s) => !s.isEmpty).map((s) => s.sheetName)
        setSelectedSheets(nonEmpty)
        setPreviewSheetName(data.sheets?.[0]?.sheetName || null)
        setHeaderOverrides({})
      } catch (err) {
        publishBanner({ type: 'error', text: err.message })
      } finally {
        setExcelInspecting(false)
      }
    },
    [publishBanner]
  )

  useEffect(() => {
    if (initialFile && initialFile !== lastAutoInspectedRef.current) {
      lastAutoInspectedRef.current = initialFile
      inspectFile(initialFile)
    }
  }, [initialFile, inspectFile])

  const toggleSheetSelection = (sheetName) => {
    setSelectedSheets((prev) =>
      prev.includes(sheetName) ? prev.filter((s) => s !== sheetName) : [...prev, sheetName]
    )
  }

  const handleCancel = () => {
    setInspectedWorkbook(null)
    setSelectedSheets([])
    setPreviewSheetName(null)
    setHeaderOverrides({})
    publishBanner(null)
    lastAutoInspectedRef.current = null
    if (typeof onCancel === 'function') {
      onCancel()
    }
  }

  const handleExcelImport = async () => {
    if (!inspectedWorkbook?.stagingId || selectedSheets.length === 0 || excelImporting) return
    setExcelImporting(true)
    publishBanner(null)

    try {
      const resp = await apiPost(
        '/api/business/excel/import',
        {
          stagingId: inspectedWorkbook.stagingId,
          selectedSheets,
          headerRowOverrides: headerOverrides,
          replaceExisting
        },
        { timeout: 60000 }
      )
      const data = resp.data
      if (!data?.success) throw new Error(data?.error || 'Import failed.')

      // Only transition analysis & clear stale filter state AFTER a confirmed successful import
      const customDetails = {
        ...(data.customDetails || {}),
        name: inspectedWorkbook.filename,
        totalRecords: (data.importedSheets || []).reduce((acc, s) => acc + (s.rowCount || 0), 0),
        relationships: data.relationships?.length ? data.relationships : data.customDetails?.relationships || []
      }

      clearAnalysis()
      try {
        localStorage.removeItem(ACTIVE_CONN_KEY)
        sessionStorage.removeItem(FILTER_STORAGE_KEY)
      } catch {}

      const draft = createAnalysisForDataset('Custom Upload', customDetails)
      const completed = completeAnalysis(draft)
      saveAnalysis(completed)

      const successMessage = `Imported ${data.importedSheets.length} sheet(s) from ${data.filename} (${customDetails.relationships?.length || 0} cross-sheet relationship(s) detected). Ready in BI Dashboard & Copilot!`
      publishBanner({ type: 'success', text: successMessage })

      setInspectedWorkbook(null)
      lastAutoInspectedRef.current = null

      if (typeof onImportSuccess === 'function') {
        await onImportSuccess({ data, completedAnalysis: completed })
      }
    } catch (err) {
      publishBanner({ type: 'error', text: err.response?.data?.error || err.message })
    } finally {
      setExcelImporting(false)
    }
  }

  const activePreviewSheet = inspectedWorkbook?.sheets?.find((s) => s.sheetName === previewSheetName)

  return (
    <div className={compact ? 'space-y-4 text-left' : 'card p-6 border border-white/10 bg-dark-900/70'}>
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-500" />
            Multi-Sheet Excel Workbook Upload (.xlsx / .xls)
          </h2>
          <p className="text-xs text-gray-400 mt-1">
            Each selected worksheet is imported as a separate relational table and automatically scanned for cross-sheet keys. Max 25 MB, 30 sheets.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="button-primary cursor-pointer px-4 py-2.5 text-sm font-semibold inline-flex items-center gap-2">
            {excelInspecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
            {excelInspecting ? 'Inspecting Workbook...' : 'Select .xlsx or .xls File'}
            <input
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              disabled={excelInspecting || excelImporting}
              onChange={(e) => {
                const chosen = e.target.files?.[0]
                e.target.value = ''
                inspectFile(chosen)
              }}
            />
          </label>
          {(inspectedWorkbook || onCancel) && (
            <button
              type="button"
              onClick={handleCancel}
              disabled={excelInspecting || excelImporting}
              className="px-3 py-2.5 rounded-lg border border-white/15 bg-dark-800/60 hover:bg-dark-800 text-xs font-semibold text-gray-300 inline-flex items-center gap-1 disabled:opacity-50"
            >
              <X className="w-3.5 h-3.5" /> Cancel
            </button>
          )}
        </div>
      </div>

      {localBanner && (compact || !onStatusChange) && (
        <div
          className={`flex items-start gap-2.5 p-3.5 rounded-xl border text-xs mt-4 ${
            localBanner.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500'
              : 'bg-red-500/10 border-red-500/30 text-red-500'
          }`}
        >
          {localBanner.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span className="flex-1">{localBanner.text}</span>
        </div>
      )}

      {inspectedWorkbook && (
        <div className="mt-6 space-y-5 border-t border-white/10 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-bold text-white">
                {inspectedWorkbook.filename}{' '}
                <span className="text-xs font-normal text-gray-400">
                  ({(inspectedWorkbook.fileSize / 1024).toFixed(1)} KB • {inspectedWorkbook.sheetCount} sheet(s))
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="flex items-center gap-2 text-gray-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                  className="accent-primary"
                />
                Replace existing workspace tables
              </label>
              <button
                type="button"
                onClick={handleExcelImport}
                disabled={excelImporting || selectedSheets.length === 0}
                className="button-primary px-4 py-2 text-xs font-bold disabled:opacity-50"
              >
                {excelImporting ? (
                  <span className="flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Importing &amp; Indexing...
                  </span>
                ) : (
                  `Import ${selectedSheets.length} Selected Sheet(s)`
                )}
              </button>
            </div>
          </div>

          {/* Sheet Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {(inspectedWorkbook.sheets || []).map((sheet) => {
              const isSelected = selectedSheets.includes(sheet.sheetName)
              const isPreview = previewSheetName === sheet.sheetName
              return (
                <div
                  key={sheet.sheetName}
                  className={`p-3.5 rounded-xl border transition-all ${
                    isSelected
                      ? 'bg-emerald-500/10 border-emerald-500/40'
                      : 'bg-dark-800/50 border-white/10 opacity-75'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 cursor-pointer font-semibold text-sm text-white">
                      <input
                        type="checkbox"
                        disabled={sheet.isEmpty}
                        checked={isSelected}
                        onChange={() => toggleSheetSelection(sheet.sheetName)}
                        className="accent-emerald-500"
                      />
                      {sheet.sheetName}
                    </label>
                    <button
                      type="button"
                      onClick={() => setPreviewSheetName(sheet.sheetName)}
                      className={`text-[11px] px-2 py-0.5 rounded border ${
                        isPreview
                          ? 'bg-primary/20 border-primary/40 text-white font-semibold'
                          : 'border-white/15 text-gray-400 hover:text-white'
                      }`}
                    >
                      Preview
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-gray-400">
                    {sheet.isEmpty ? (
                      <span className="text-amber-500 font-medium">Empty Sheet (Skipped)</span>
                    ) : (
                      <>
                        <span>{sheet.rowCount} rows</span>
                        <span>•</span>
                        <span>{sheet.columnCount} cols</span>
                        <span>•</span>
                        <span className="font-mono text-gray-300">→ {sheet.tableName}</span>
                      </>
                    )}
                  </div>
                  {!sheet.isEmpty && (
                    <div className="mt-2 flex items-center gap-2 text-[11px] text-gray-400">
                      <span>Header row:</span>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={headerOverrides[sheet.sheetName] ?? sheet.headerRow ?? 1}
                        onChange={(e) =>
                          setHeaderOverrides((prev) => ({
                            ...prev,
                            [sheet.sheetName]: Number(e.target.value) || 1
                          }))
                        }
                        className="w-14 bg-dark-900 border border-white/15 rounded px-1.5 py-0.5 text-white text-center"
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* Sheet Preview Table */}
          {activePreviewSheet && !activePreviewSheet.isEmpty && (
            <div className="border border-white/10 rounded-xl bg-dark-950/40 overflow-hidden">
              <div className="px-4 py-2.5 bg-dark-800/60 border-b border-white/10 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-white flex items-center gap-1.5">
                  <TableIcon className="w-3.5 h-3.5 text-primary" />
                  Preview: {activePreviewSheet.sheetName} (First {activePreviewSheet.previewRows?.length || 0} rows)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(activePreviewSheet.columns || []).slice(0, 8).map((c) => (
                    <span
                      key={c.name}
                      className="text-[10px] px-2 py-0.5 rounded bg-dark-900 border border-white/10 text-gray-300 font-mono"
                    >
                      {c.name}: <span className="text-sky-500">{c.type}</span>
                    </span>
                  ))}
                </div>
              </div>
              <div className="overflow-x-auto max-h-64">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-dark-800/40 text-gray-400">
                    <tr>
                      {(activePreviewSheet.columns || []).map((c) => (
                        <th key={c.name} className="px-3 py-2 border-b border-white/10 whitespace-nowrap">
                          {c.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {(activePreviewSheet.previewRows || []).map((r, idx) => (
                      <tr key={idx}>
                        {(activePreviewSheet.columns || []).map((c) => (
                          <td key={c.name} className="px-3 py-1.5 text-gray-300 font-mono whitespace-nowrap">
                            {r?.[c.name] === null || r?.[c.name] === undefined ? (
                              <span className="text-gray-500">null</span>
                            ) : (
                              String(r[c.name])
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
