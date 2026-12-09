import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import * as recheckDomain from '@/domain/recheck'

const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) throw new Error(`没有登记名为 ${key} 的业务模块`)
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (!pairs.length) return rows
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const domain = domainFor(key)
  const missing = domain.validate(values)
  if (missing.length) {
    return { ok: false, message: `校验失败：${missing.join('、')}` }
  }
  const crossIssues = domain.validateCrossModule ? domain.validateCrossModule(values) : []
  if (crossIssues.length) {
    const warnings = crossIssues.join('; ')
    if (!warnings.includes('未找到')) {
      return { ok: false, message: `跨模块校验警告：${warnings}` }
    }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  const extraMsg = crossIssues.length ? ` (跨模块提示：${crossIssues.join(', ')})` : ''
  return { ok: true, message: `${meta.entity}已登记${extraMsg}` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const domain = domainFor(key)
  const target = domain.actionTarget(action)
  if (!target) return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    const sourceField = hold.source_match_field ?? hold.match_field
    const blockingStatuses = Array.isArray(hold.source_status) ? hold.source_status : [hold.source_status]
    const blocked =
      !link ||
      listRows(hold.source).some(
        (sourceRow) =>
          String(sourceRow[sourceField] ?? '').includes(String(link)) &&
          blockingStatuses.includes(String(sourceRow.status)),
      )
    if (blocked) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const settledStatuses = [lastStatus, '已确认', '已完成']
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: !settledStatuses.includes(target),
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)

  // 跨模块联动: 确认剖面后同步更新基线
  if (key === 'profile' && action === '确认剖面') {
    syncBaselineOnProfileConfirm(updated)
  }
  if (key === 'bundle' && action === '确认捆包') {
    syncChunksOnBundleConfirm(updated)
  }
  if (key === 'chunk' && action === '确认分片') {
    syncRecheckSummariesOnEvidenceChange(updated)
  }

  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

function syncBaselineOnProfileConfirm(profile: EntryRow): void {
  const version = String(profile['生效版本'] || '').trim()
  if (!version) return
  const baselines = listRows('baseline')
  const hasBaseline = baselines.some(row => String(row['基线版本'] || '') === version)
  if (!hasBaseline) {
    const newId = Math.max(0, ...baselines.map(r => Number(r.id) || 0)) + 1
    const baselineEntry: EntryRow = {
      id: newId,
      基线版本: version,
      测量指标: 'profile_confirm_auto',
      基线数值: '0',
      登记编号: `BASE-${String(newId).padStart(4, '0')}`,
      负责人: String(profile['负责人'] || 'system'),
      生效版本: version,
      附注: `由${profile['剖面名称']}确认时自动生成`,
      status: '草稿',
      pending: true,
      abnormal: false,
    }
    saveRows('baseline', [...baselines, baselineEntry])
  }
}

function syncChunksOnBundleConfirm(bundle: EntryRow): void {
  const bundleName = String(bundle['捆包名称'] || '').trim()
  if (!bundleName) return
  const chunks = listRows('chunk')
  const affectedChunks = chunks.filter(row => String(row['所属捆包'] || '').includes(bundleName))
  if (!affectedChunks.length) return
  const updatedChunks = chunks.map(row => {
    if (String(row['所属捆包'] || '').includes(bundleName) && row.status === '草稿') {
      return { ...row, status: '待确认', pending: true }
    }
    return row
  })
  saveRows('chunk', updatedChunks)
}

// 剖面分片证据变化后，实时重算并回写相关进行中复核的汇总，避免清单上的待复核/阻塞数过期。
function syncRecheckSummariesOnEvidenceChange(chunk: EntryRow): void {
  const bundleName = String(chunk['所属捆包'] || '').trim()
  if (!bundleName) return
  const rechecks = listRows(recheckDomain.MODULE)
  if (!rechecks.length) return
  const next = rechecks.map((row) =>
    recheckDomain.OPEN_STATUSES.includes(String(row.status)) &&
    String(row['关联捆包'] || '').includes(bundleName)
      ? recheckDomain.refreshRowSummary(row)
      : row,
  )
  saveRows(recheckDomain.MODULE, next)
}

export function batchCreate(key: string, entries: Record<string, string>[]): { results: ActionResult[]; successCount: number } {
  const results: ActionResult[] = []
  let successCount = 0
  for (const entry of entries) {
    const result = createEntry(key, entry)
    results.push(result)
    if (result.ok) successCount++
  }
  return { results, successCount }
}

export function batchAction(key: string, action: string): { results: ActionResult[]; successCount: number } {
  const rows = listRows(key)
  const results: ActionResult[] = []
  let successCount = 0
  for (const row of rows) {
    if (row.status === '草稿') {
      const result = runAction(key, Number(row.id), action)
      results.push(result)
      if (result.ok) successCount++
    }
  }
  return { results, successCount }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(key: string, filters: Record<string, string> = {}): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => String(row[field] ?? '')), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function exportAllModules(): { filename: string; content: string } {
  const allModuleRows = allRows()
  const lines: string[] = ['module,id,status,']
  for (const [key, rows] of Object.entries(allModuleRows)) {
    const meta = moduleMeta(key)
    if (!lines.length) lines.push(`module,id,${meta.fields.join(',')},status`)
    for (const row of rows) {
      lines.push([key, row.id, ...meta.fields.map(f => String(row[f] ?? '')), row.status].map(csvCell).join(','))
    }
  }
  return { filename: 'all-modules-export.csv', content: `\uFEFF${lines.join('\n')}` }
}

export function exportJSON(key: string, filters: Record<string, string> = {}): string {
  const rows = filterRows(listRows(key), filters)
  return JSON.stringify({ module: key, exportedAt: new Date().toISOString(), count: rows.length, rows }, null, 2)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}

export function crossModuleAnalysis(): { key: string; name: string; crossCheckCount: number }[] {
  const modules = [...MODULE_BY_KEY.values()]
  return modules.map(meta => {
    const rows = listRows(meta.key)
    let crossCheckCount = 0
    const domain = domainFor(meta.key)
    if (domain.validateCrossModule) {
      for (const row of rows) {
        const values: Record<string, string> = {}
        for (const field of meta.fields) {
          values[field] = String(row[field] ?? '')
        }
        const issues = domain.validateCrossModule(values)
        crossCheckCount += issues.length
      }
    }
    return { key: meta.key, name: meta.name, crossCheckCount }
  })
}

export function detectAnomalies(key: string): { rowId: number; message: string }[] {
  const domain = domainFor(key)
  if (domain.detectAnomalies) {
    return domain.detectAnomalies(listRows(key))
  }
  return []
}

export function getAggregations(key: string): Record<string, unknown> | null {
  const domain = domainFor(key)
  if (domain.aggregations) {
    return domain.aggregations(listRows(key))
  }
  return null
}

// ---- 生产资产复核 ----

export function recheckViews() {
  return recheckDomain.listRecheckViews()
}

export function getRecheckView(id: number) {
  const row = listRows(recheckDomain.MODULE).find((item) => Number(item.id) === id)
  return row ? recheckDomain.buildView(row) : null
}

export type RecheckImportResult = {
  ok: boolean
  message: string
  id?: number
  blocked?: number
  actionable?: number
}

// 导入一份真实生产资产复核清单：校验通过后落一条复核，结论汇总回写在该捆包的待复核清单上。
export function importRecheck(text: string, owner: string): RecheckImportResult {
  const parsed = recheckDomain.parseChecklist(text)
  if (!parsed.ok) return { ok: false, message: parsed.error }
  const issues = recheckDomain.validateImport(parsed.doc)
  if (issues.length) return { ok: false, message: `导入被拒绝：${issues.join('；')}` }
  const row = recheckDomain.buildRecheckRow(parsed.doc, owner)
  saveRows(recheckDomain.MODULE, [...listRows(recheckDomain.MODULE), row])
  const view = recheckDomain.buildView(row)
  return {
    ok: true,
    message: `已绑定捆包“${parsed.doc.bundleName}”并锁定发行 ${parsed.doc.releaseVersion}，共 ${view.counts.total} 个入口，可复测 ${view.counts.actionable} 个、阻塞 ${view.counts.blocked} 个`,
    id: Number(row.id),
    blocked: view.counts.blocked,
    actionable: view.counts.actionable,
  }
}

export function sampleRecheckChecklist(bundleName: string, releaseVersion: string): string {
  return JSON.stringify(recheckDomain.sampleChecklist(bundleName, releaseVersion), null, 2)
}

// 复核动作闸口：发起/完成都要先过领域前置条件，再走统一状态流转。
export function runRecheckAction(id: number, action: string): ActionResult {
  const rows = listRows(recheckDomain.MODULE)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的资产复核` }
  const gate = recheckDomain.actionGate(rows[index], action)
  if (gate) return { ok: false, message: gate }
  return runAction(recheckDomain.MODULE, id, action)
}

export function markRecheckEntry(id: number, resourcePath: string, outcome: recheckDomain.RecheckOutcome): ActionResult {
  const rows = listRows(recheckDomain.MODULE)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的资产复核` }
  const result = recheckDomain.markEntry(rows[index], resourcePath, outcome)
  if (!result.ok || !result.row) return { ok: false, message: result.message }
  const next = [...rows]
  next[index] = result.row
  saveRows(recheckDomain.MODULE, next)
  return { ok: true, message: result.message }
}

export function resetRecheckEntry(id: number, resourcePath: string): ActionResult {
  const rows = listRows(recheckDomain.MODULE)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的资产复核` }
  const result = recheckDomain.resetEntry(rows[index], resourcePath)
  if (!result.ok || !result.row) return { ok: false, message: result.message }
  const next = [...rows]
  next[index] = result.row
  saveRows(recheckDomain.MODULE, next)
  return { ok: true, message: result.message }
}

// 资源捆包工作台读取：该捆包当前挂着哪些进行中的复核（待复核清单回写入口）。
export function bundleRecheckSummary(bundleName: string) {
  return recheckDomain
    .openRechecksForBundle(bundleName)
    .map((row) => recheckDomain.buildView(row))
    .map((view) => ({
      id: Number(view.row.id),
      code: String(view.row['复核编号']),
      pinnedVersion: view.pinnedVersion,
      status: String(view.row.status),
      evidenceState: view.evidenceState,
      actionable: view.counts.actionable,
      done: view.counts.done,
      blocked: view.counts.blocked,
      laterVersions: view.laterVersions,
    }))
}