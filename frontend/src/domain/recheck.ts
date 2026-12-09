import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

// 生产资产复核：把真实发行的生产资产复核清单导入工作台，结论回写资源捆包的待复核清单，
// 现场工程师按可验证入口发起浏览器复测。复核一旦领用即锁定发行，后续到达的新发行不会换领。

export const MODULE = 'recheck'
export const ENTITY = '资产复核'
export const NAME = '生产资产复核'
export const OPERATION_TERM = '发起复测'

export const FIELDS = [
  '复核编号',
  '关联捆包',
  '发行版本',
  '复核清单来源',
  '证据状态',
  '待复核入口',
  '已完成入口',
  '阻塞入口',
  '登记编号',
  '负责人',
  '附注',
]
export const REQUIRED_FIELDS = ['复核编号', '关联捆包', '发行版本']
export const STATUS_ORDER = ['待复核', '复测中', '已完成', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  发起复测: '复测中',
  完成复核: '已完成',
  撤回记录: '已撤回',
}

// 明细 JSON 持久化在这一列上，表格只渲染 FIELDS，结构化入口数据不直接铺开。
export const DETAIL_FIELD = '复核明细'
export const OPEN_STATUSES = ['待复核', '复测中']
export const TERMINAL_STATUSES = ['已完成', '已撤回']

export const STAGES = ['工作台首开', '图册首开', '图册剖面'] as const
export type RecheckStage = (typeof STAGES)[number]

// 仅图册剖面依赖剖面分片交付证据；工作台与图册首开脚本在首开时即可检查。
const STAGE_NEEDS_CHUNK: Record<RecheckStage, boolean> = {
  工作台首开: false,
  图册首开: false,
  图册剖面: true,
}

export type RecheckOutcome = '通过' | '不通过'

// 导入清单中的单条生产资产复核项。
export type RecheckEntryInput = {
  resourcePath: string
  stage: RecheckStage
  entryLabel: string
  entryUrl: string
  expectedVersion: string
  present: boolean
  note?: string
}

// 导入的整份真实生产资产复核清单。
export type RecheckChecklist = {
  source: string
  releaseVersion: string
  bundleName: string
  importedAt?: string
  entries: RecheckEntryInput[]
}

// 持久化的入口明细：复测结论需要跨刷新保留，证据可达性则每次实时重算。
export type RecheckDetailEntry = RecheckEntryInput & {
  done: boolean
  doneAt: string | null
  outcome: RecheckOutcome | ''
}

export type EntryLiveStatus = '已完成' | '待复测' | '阻塞'

export type RecheckEntryView = RecheckDetailEntry & {
  stageAvailable: boolean
  actionable: boolean
  liveStatus: EntryLiveStatus
  blockReason: string | null
}

export type RecheckView = {
  row: EntryRow
  entries: RecheckEntryView[]
  evidenceState: '可复测' | '待证据'
  pinnedVersion: string
  laterVersions: string[]
  counts: { total: number; done: number; actionable: number; blocked: number }
  canStart: boolean
  startBlockReason: string | null
  canFinish: boolean
  finishBlockReason: string | null
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

// 复核模块不使用通用建单的跨模块校验，导入走 validateImport；保留空实现以对齐领域模块结构。
export function validateCrossModule(): string[] {
  return []
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

// 严格解析粘贴进来的生产资产清单，任何字段缺漏都明确报错，不静默吞掉。
export function parseChecklist(text: string): { ok: true; doc: RecheckChecklist } | { ok: false; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: '清单不是合法 JSON，请检查后重新粘贴' }
  }
  if (!isRecord(raw)) return { ok: false, error: '清单顶层必须是对象' }
  const source = String(raw.source ?? '').trim()
  const releaseVersion = String(raw.releaseVersion ?? '').trim()
  const bundleName = String(raw.bundleName ?? '').trim()
  if (!source) return { ok: false, error: '缺少复核清单来源 source' }
  if (!releaseVersion) return { ok: false, error: '缺少发行版本 releaseVersion' }
  if (!bundleName) return { ok: false, error: '缺少资源捆包 bundleName' }
  if (!Array.isArray(raw.entries) || raw.entries.length === 0) {
    return { ok: false, error: '清单 entries 必须是非空数组' }
  }
  const entries: RecheckEntryInput[] = []
  const seen = new Set<string>()
  for (const [index, item] of raw.entries.entries()) {
    if (!isRecord(item)) return { ok: false, error: `第 ${index + 1} 条入口不是对象` }
    const resourcePath = String(item.resourcePath ?? '').trim()
    const stage = String(item.stage ?? '').trim() as RecheckStage
    const entryLabel = String(item.entryLabel ?? '').trim()
    const entryUrl = String(item.entryUrl ?? '').trim()
    const expectedVersion = String(item.expectedVersion ?? '').trim() || releaseVersion
    const present = item.present !== false
    if (!resourcePath) return { ok: false, error: `第 ${index + 1} 条入口缺少资源路径 resourcePath` }
    if (!STAGES.includes(stage)) return { ok: false, error: `第 ${index + 1} 条入口阶段 stage 必须是 ${STAGES.join('、')} 之一` }
    if (!entryLabel) return { ok: false, error: `第 ${index + 1} 条入口缺少可验证入口名称 entryLabel` }
    if (!/^https?:\/\/.+/.test(entryUrl)) return { ok: false, error: `第 ${index + 1} 条入口地址 entryUrl 必须以 http(s):// 开头` }
    const uniqueKey = `${stage}::${resourcePath}`
    if (seen.has(uniqueKey)) return { ok: false, error: `第 ${index + 1} 条入口与前文重复：${stage} ${resourcePath}` }
    seen.add(uniqueKey)
    entries.push({ resourcePath, stage, entryLabel, entryUrl, expectedVersion, present, note: String(item.note ?? '').trim() })
  }
  return { ok: true, doc: { source, releaseVersion, bundleName, entries } }
}

// 剖面分片证据：该捆包已有“已确认”的拆包分片，才视为剖面内容交付到位。
export function chunkEvidenceDelivered(bundleName: string): boolean {
  if (!bundleName) return false
  return listRows('chunk').some(
    (row) => String(row['所属捆包'] ?? '').includes(bundleName) && row.status === '已确认',
  )
}

function stageAvailable(stage: RecheckStage, bundleName: string): boolean {
  if (!STAGE_NEEDS_CHUNK[stage]) return true
  return chunkEvidenceDelivered(bundleName)
}

export function readDetail(row: EntryRow): RecheckDetailEntry[] {
  const raw = row[DETAIL_FIELD]
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isRecord).map((item) => ({
      resourcePath: String(item.resourcePath ?? ''),
      stage: (STAGES.includes(String(item.stage) as RecheckStage) ? item.stage : '工作台首开') as RecheckStage,
      entryLabel: String(item.entryLabel ?? ''),
      entryUrl: String(item.entryUrl ?? ''),
      expectedVersion: String(item.expectedVersion ?? ''),
      present: item.present !== false,
      note: String(item.note ?? ''),
      done: item.done === true,
      doneAt: item.doneAt ? String(item.doneAt) : null,
      outcome: item.outcome === '通过' || item.outcome === '不通过' ? item.outcome : '',
    }))
  } catch {
    return []
  }
}

export function serializeDetail(entries: RecheckDetailEntry[]): string {
  return JSON.stringify(entries)
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((part) => parseInt(part, 10) || 0)
  const pb = b.split('.').map((part) => parseInt(part, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return a.localeCompare(b)
}

// 同一捆包后续并发到达的新发行：只做提示，绝不替换已领用复核锁定的发行。
function detectLaterVersions(bundleName: string, pinnedVersion: string): string[] {
  const versions = new Set<string>()
  for (const row of listRows('bundle')) {
    if (String(row['捆包名称'] ?? '').includes(bundleName)) {
      versions.add(String(row['生效版本'] ?? '').trim())
    }
  }
  for (const row of listRows('chunk')) {
    if (String(row['所属捆包'] ?? '').includes(bundleName)) {
      versions.add(String(row['生效版本'] ?? '').trim())
    }
  }
  return [...versions].filter((version) => version && compareSemver(version, pinnedVersion) > 0)
}

function evaluateEntry(entry: RecheckDetailEntry, bundleName: string): RecheckEntryView {
  const available = stageAvailable(entry.stage, bundleName)
  let blockReason: string | null = null
  if (!entry.present) {
    blockReason = '清单标注该资产在本发行缺失，需等候生产证据补全'
  } else if (!available) {
    blockReason = '图册剖面分片尚未交付确认，需先等候剖面证据补全'
  }
  const actionable = entry.present && available && !entry.done
  const liveStatus: EntryLiveStatus = entry.done ? '已完成' : actionable ? '待复测' : '阻塞'
  return { ...entry, stageAvailable: available, actionable, liveStatus, blockReason }
}

export function buildView(row: EntryRow): RecheckView {
  const bundleName = String(row['关联捆包'] ?? '')
  const pinnedVersion = String(row['发行版本'] ?? '')
  const entries = readDetail(row).map((entry) => evaluateEntry(entry, bundleName))
  const done = entries.filter((entry) => entry.done).length
  const blocked = entries.filter((entry) => entry.liveStatus === '阻塞').length
  const actionable = entries.filter((entry) => entry.actionable).length
  const evidenceState: RecheckView['evidenceState'] = actionable > 0 || done > 0 ? '可复测' : '待证据'

  let startBlockReason: string | null = null
  if (actionable === 0) {
    const missingChunk = entries.some((entry) => entry.present && !entry.stageAvailable)
    const missingAsset = entries.some((entry) => !entry.present)
    const reasons: string[] = []
    if (missingChunk) reasons.push('图册剖面分片证据未交付')
    if (missingAsset) reasons.push('存在清单标注缺失的生产资产')
    startBlockReason = reasons.length ? `暂不能发起复测：${reasons.join('、')}` : '暂无可复测入口'
  }
  let finishBlockReason: string | null = null
  if (actionable > 0) {
    finishBlockReason = `还有 ${actionable} 个可复测入口未完成复测`
  } else if (blocked > 0) {
    finishBlockReason = `还有 ${blocked} 个入口被证据阻塞，需先等候证据补全并复测`
  }

  return {
    row,
    entries,
    evidenceState,
    pinnedVersion,
    laterVersions: detectLaterVersions(bundleName, pinnedVersion),
    counts: { total: entries.length, done, actionable, blocked },
    canStart: actionable > 0,
    startBlockReason,
    canFinish: entries.length > 0 && actionable === 0 && blocked === 0,
    finishBlockReason,
  }
}

export function listRecheckViews(): RecheckView[] {
  return listRows(MODULE).map(buildView)
}

export function findOpenRecheck(bundleName: string): EntryRow | undefined {
  if (!bundleName) return undefined
  return listRows(MODULE).find(
    (row) =>
      OPEN_STATUSES.includes(String(row.status)) &&
      String(row['关联捆包'] ?? '').includes(bundleName),
  )
}

export function openRechecksForBundle(bundleName: string): EntryRow[] {
  if (!bundleName) return []
  return listRows(MODULE).filter(
    (row) =>
      OPEN_STATUSES.includes(String(row.status)) &&
      String(row['关联捆包'] ?? '').includes(bundleName),
  )
}

// 导入前的完整校验：捆包必须存在、同一捆包不能被两份进行中的复核重复领用。
export function validateImport(doc: RecheckChecklist): string[] {
  const issues: string[] = []
  const bundleExists = listRows('bundle').some((row) =>
    String(row['捆包名称'] ?? '').includes(doc.bundleName),
  )
  if (!bundleExists) issues.push(`资源捆包“${doc.bundleName}”在资源捆包模块中不存在，无法绑定复核`)
  const claimed = findOpenRecheck(doc.bundleName)
  if (claimed) {
    issues.push(
      `捆包“${doc.bundleName}”已有进行中的复核 ${String(claimed['复核编号'])}，` +
        '不能把已领用申请换成另一个发行；请先完成或撤回当前复核',
    )
  }
  const versionMismatch = doc.entries.filter(
    (entry) => entry.expectedVersion && entry.expectedVersion !== doc.releaseVersion,
  )
  if (versionMismatch.length) {
    issues.push(`有 ${versionMismatch.length} 条入口声明版本与清单发行版本 ${doc.releaseVersion} 不一致`)
  }
  return issues
}

export function nextRecheckId(): number {
  const rows = listRows(MODULE)
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

export function nextRecheckCode(): string {
  const rows = listRows(MODULE)
  const maxSeq = rows.reduce((max, row) => {
    const match = String(row['复核编号'] ?? '').match(/RECH-(\d+)/)
    return match ? Math.max(max, parseInt(match[1], 10)) : max
  }, 0)
  return `RECH-${String(maxSeq + 1).padStart(4, '0')}`
}

export function buildRecheckRow(doc: RecheckChecklist, owner: string): EntryRow {
  const id = nextRecheckId()
  const code = nextRecheckCode()
  const detail: RecheckDetailEntry[] = doc.entries.map((entry) => ({
    ...entry,
    done: false,
    doneAt: null,
    outcome: '',
  }))
  const view = buildView({
    id,
    status: '待复核',
    pending: true,
    abnormal: false,
    复核编号: code,
    关联捆包: doc.bundleName,
    发行版本: doc.releaseVersion,
    [DETAIL_FIELD]: serializeDetail(detail),
  } as EntryRow)
  return {
    id,
    status: '待复核',
    pending: true,
    abnormal: view.counts.blocked > 0,
    复核编号: code,
    关联捆包: doc.bundleName,
    发行版本: doc.releaseVersion,
    复核清单来源: doc.source,
    证据状态: view.evidenceState,
    待复核入口: String(view.counts.actionable),
    已完成入口: '0',
    阻塞入口: String(view.counts.blocked),
    登记编号: code,
    负责人: owner || 'field-engineer',
    附注: `导入自 ${doc.source}，锁定发行 ${doc.releaseVersion}`,
    [DETAIL_FIELD]: serializeDetail(detail),
  }
}

// 汇总字段回写：列表上直接读到可复测/已完成/阻塞入口数与证据状态。
export function refreshRowSummary(row: EntryRow): EntryRow {
  const view = buildView(row)
  return {
    ...row,
    abnormal: view.counts.blocked > 0,
    证据状态: view.evidenceState,
    待复核入口: String(view.counts.actionable),
    已完成入口: String(view.counts.done),
    阻塞入口: String(view.counts.blocked),
  }
}

export function markEntry(
  row: EntryRow,
  resourcePath: string,
  outcome: RecheckOutcome,
): { ok: boolean; message: string; row?: EntryRow } {
  const entries = readDetail(row)
  const target = entries.find((entry) => entry.resourcePath === resourcePath)
  if (!target) return { ok: false, message: `没有找到入口 ${resourcePath}` }
  const view = evaluateEntry(target, String(row['关联捆包'] ?? ''))
  if (!view.actionable) {
    return { ok: false, message: view.blockReason ?? '该入口当前不具备复测前提，无法登记结果' }
  }
  target.done = true
  target.outcome = outcome
  target.doneAt = new Date().toISOString().slice(0, 19).replace('T', ' ')
  const updated = refreshRowSummary({ ...row, [DETAIL_FIELD]: serializeDetail(entries) })
  return { ok: true, message: `入口 ${resourcePath} 已登记复测${outcome}`, row: updated }
}

export function resetEntry(row: EntryRow, resourcePath: string): { ok: boolean; message: string; row?: EntryRow } {
  const entries = readDetail(row)
  const target = entries.find((entry) => entry.resourcePath === resourcePath)
  if (!target) return { ok: false, message: `没有找到入口 ${resourcePath}` }
  target.done = false
  target.outcome = ''
  target.doneAt = null
  const updated = refreshRowSummary({ ...row, [DETAIL_FIELD]: serializeDetail(entries) })
  return { ok: true, message: `入口 ${resourcePath} 已退回待复测`, row: updated }
}

// 模块动作的前置闸口：发起复测须有可复测入口；完成复核须所有入口都已复测且无阻塞。
export function actionGate(row: EntryRow, action: string): string | null {
  const view = buildView(row)
  if (action === '发起复测') return view.startBlockReason
  if (action === '完成复核') return view.finishBlockReason
  return null
}

// 供“载入示例清单”使用的真实发行样例：覆盖三个复测阶段。
export function sampleChecklist(bundleName: string, releaseVersion: string): RecheckChecklist {
  return {
    source: `prod-asset-manifest@${releaseVersion}`,
    releaseVersion,
    bundleName,
    entries: [
      {
        resourcePath: '/static/workbench-init.js',
        stage: '工作台首开',
        entryLabel: '工作台首开初始化脚本',
        entryUrl: 'https://example.com/workbench',
        expectedVersion: releaseVersion,
        present: true,
        note: '首开主入口脚本',
      },
      {
        resourcePath: '/static/gallery-shell.js',
        stage: '图册首开',
        entryLabel: '图册首开外壳脚本',
        entryUrl: 'https://example.com/gallery',
        expectedVersion: releaseVersion,
        present: true,
        note: '图册首开两个常驻脚本之一',
      },
      {
        resourcePath: '/static/gallery-section.chunk.js',
        stage: '图册剖面',
        entryLabel: '图册剖面分片入口',
        entryUrl: 'https://example.com/gallery#section',
        expectedVersion: releaseVersion,
        present: true,
        note: '点击剖面时按需加载的分片',
      },
    ],
  }
}

export function aggregations(rows: EntryRow[]) {
  const views = rows.map(buildView)
  return {
    recheckTotal: rows.length,
    openRechecks: rows.filter((row) => OPEN_STATUSES.includes(String(row.status))).length,
    finishedRechecks: rows.filter((row) => row.status === '已完成').length,
    actionableEntries: views.reduce((sum, view) => sum + view.counts.actionable, 0),
    blockedEntries: views.reduce((sum, view) => sum + view.counts.blocked, 0),
    doneEntries: views.reduce((sum, view) => sum + view.counts.done, 0),
  }
}

export function detectAnomalies(rows: EntryRow[]): { rowId: number; message: string }[] {
  const anomalies: { rowId: number; message: string }[] = []
  for (const view of rows.map(buildView)) {
    if (view.counts.blocked > 0) {
      anomalies.push({
        rowId: Number(view.row.id),
        message: `复核 ${String(view.row['复核编号'])} 有 ${view.counts.blocked} 个入口因证据缺失阻塞`,
      })
    }
    for (const version of view.laterVersions) {
      anomalies.push({
        rowId: Number(view.row.id),
        message: `复核 ${String(view.row['复核编号'])} 锁定发行 ${view.pinnedVersion}，检测到更新发行 ${version}（保持原领用不换领）`,
      })
    }
  }
  return anomalies
}
