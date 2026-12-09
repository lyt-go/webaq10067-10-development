import { SEED_ROWS } from '@/data/seed'
import { allRows, saveRows } from '@/data/local-store'
import {
  importRecheck,
  recheckViews,
  getRecheckView,
  runRecheckAction,
  markRecheckEntry,
  resetRecheckEntry,
  runAction,
  listEntries,
  bundleRecheckSummary,
  sampleRecheckChecklist,
} from '@/api/local-service'
import { saveRows as storeSave } from '@/data/local-store'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    pass += 1
    console.log(`  PASS  ${name}`)
  } else {
    fail += 1
    console.log(`  FAIL  ${name} ${detail}`)
  }
}

// 用纯内存存储替换 localStorage，避免依赖浏览器环境。
const memory: Record<string, unknown> = {}
;(globalThis as { window?: unknown }).window = undefined
;(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (k in memory ? memory[k] : null),
  setItem: (k: string, v: unknown) => {
    memory[k] = v
  },
}

function resetAll() {
  for (const key of Object.keys(memory)) delete memory[key]
  storeSave('__init__', [])
  // 直接重建一份干净种子
  const seed = JSON.parse(JSON.stringify(SEED_ROWS))
  for (const [key, rows] of Object.entries(seed)) {
    saveRows(key, rows as never)
  }
}

console.log('场景 0：种子数据中两条复核的证据评估')
resetAll()
{
  const views = recheckViews()
  check('种子含 2 条复核', views.length === 2, `实际 ${views.length}`)
  const r1 = views.find((v) => v.row['复核编号'] === 'RECH-0001')!
  check('RECH-0001 有 1 个阻塞入口（剖面分片未确认）', r1.counts.blocked === 1, JSON.stringify(r1.counts))
  check('RECH-0001 有 2 个已完成入口', r1.counts.done === 2)
  const blockedEntry = r1.entries.find((e) => e.stage === '图册剖面')!
  check('图册剖面入口实时判定为阻塞', blockedEntry.liveStatus === '阻塞', blockedEntry.liveStatus)
  check('阻塞原因为剖面分片未交付', !!blockedEntry.blockReason && blockedEntry.blockReason.includes('剖面分片'))
  const r2 = views.find((v) => v.row['复核编号'] === 'RECH-0002')!
  check('RECH-0002（search 已确认分片）无阻塞', r2.counts.blocked === 0 && r2.counts.actionable === 3, JSON.stringify(r2.counts))
  check('RECH-0002 剖面入口可复测', r2.entries.find((e) => e.stage === '图册剖面')!.liveStatus === '待复测')
}

console.log('场景 1：缺剖面分片的新发行——首开两入口可测、剖面阻塞，且不能完成复核')
resetAll()
{
  // 全新捆包，分片尚未确认（草稿/待确认）
  const bundle = { id: 90, status: '草稿', pending: true, abnormal: false, 捆包名称: 'new-gallery', 文件数量: 10, 总体积: '1.0MB', 登记编号: 'BUND-0090', 负责人: 'z', 生效版本: '2.0.0', 附注: '' }
  saveRows('bundle', [...allRows().bundle, bundle])
  const chunk = { id: 90, status: '草稿', pending: true, abnormal: false, 分片编号: 'CHUN-0090', 所属捆包: 'new-gallery', 分片尺寸: '256KB', 登记编号: 'CHUN-0090', 负责人: 'z', 生效版本: '2.0.0', 附注: '' }
  saveRows('chunk', [...allRows().chunk, chunk])

  const doc = JSON.stringify({
    source: 'prod-asset-manifest@2.0.0',
    releaseVersion: '2.0.0',
    bundleName: 'new-gallery',
    entries: [
      { resourcePath: '/static/wb.js', stage: '工作台首开', entryLabel: 'wb', entryUrl: 'https://example.com/wb', expectedVersion: '2.0.0', present: true },
      { resourcePath: '/static/gal.js', stage: '图册首开', entryLabel: 'gal', entryUrl: 'https://example.com/gal', expectedVersion: '2.0.0', present: true },
      { resourcePath: '/static/sec.chunk.js', stage: '图册剖面', entryLabel: 'sec', entryUrl: 'https://example.com/gal#sec', expectedVersion: '2.0.0', present: true },
    ],
  })
  const res = importRecheck(doc, 'field-z')
  check('导入成功并锁定发行', res.ok && res.blocked === 1 && res.actionable === 2, res.message)
  const view = getRecheckView(res.id!)!
  check('可复测入口恰为工作台/图册首开两个', view.counts.actionable === 2)
  const finishNow = runRecheckAction(res.id!, '完成复核')
  check('证据未齐时完成复核被拒绝', !finishNow.ok && /未完成|阻塞/.test(finishNow.message), finishNow.message)
  const start = runRecheckAction(res.id!, '发起复测')
  check('存在可复测入口时可发起复测', start.ok, start.message)
  // 标记两个首开入口
  for (const path of ['/static/wb.js', '/static/gal.js']) {
    const m = markRecheckEntry(res.id!, path, '通过')
    check(`入口 ${path} 可登记通过`, m.ok, m.message)
  }
  // 剖面入口此时仍不能登记
  const markBlocked = markRecheckEntry(res.id!, '/static/sec.chunk.js', '通过')
  check('阻塞入口不能登记复测结论', !markBlocked.ok && /前提|剖面分片/.test(markBlocked.message), markBlocked.message)
  const finishStill = runRecheckAction(res.id!, '完成复核')
  check('仍有阻塞时完成复核被拒绝', !finishStill.ok, finishStill.message)

  // 证据补全：确认分片后，剖面入口实时解锁（重新打开即可辨认）
  const confirmChunk = runAction('chunk', 90, '确认分片')
  check('分片确认成功', confirmChunk.ok, confirmChunk.message)
  const reopened = getRecheckView(res.id!)!
  const sec = reopened.entries.find((e) => e.resourcePath === '/static/sec.chunk.js')!
  check('证据补全后剖面入口变为待复测', sec.liveStatus === '待复测' && sec.actionable, sec.liveStatus)
  check('补全后无阻塞', reopened.counts.blocked === 0)
  const markSec = markRecheckEntry(res.id!, '/static/sec.chunk.js', '通过')
  check('补全后剖面入口可登记', markSec.ok, markSec.message)
  const finish = runRecheckAction(res.id!, '完成复核')
  check('全部入口复测后可完成复核', finish.ok, finish.message)
}

console.log('场景 2：同一复核遇到两次发行——已领用申请不换领')
resetAll()
{
  const bundle = { id: 91, status: '草稿', pending: true, abnormal: false, 捆包名称: 'rel-bundle', 文件数量: 8, 总体积: '1.0MB', 登记编号: 'BUND-0091', 负责人: 'z', 生效版本: '3.0.0', 附注: '' }
  saveRows('bundle', [...allRows().bundle, bundle])
  const chunk = { id: 91, status: '已确认', pending: false, abnormal: false, 分片编号: 'CHUN-0091', 所属捆包: 'rel-bundle', 分片尺寸: '128KB', 登记编号: 'CHUN-0091', 负责人: 'z', 生效版本: '3.0.0', 附注: '' }
  saveRows('chunk', [...allRows().chunk, chunk])

  const doc1 = JSON.stringify({
    source: 'prod-asset-manifest@3.0.0',
    releaseVersion: '3.0.0',
    bundleName: 'rel-bundle',
    entries: [
      { resourcePath: '/static/a.js', stage: '工作台首开', entryLabel: 'a', entryUrl: 'https://example.com/a', expectedVersion: '3.0.0', present: true },
    ],
  })
  const first = importRecheck(doc1, 'field-z')
  check('首次导入 3.0.0 成功', first.ok, first.message)

  // 新发行 3.1.0 并发到达（捆包/分片出现新版本）
  saveRows('bundle', [...allRows().bundle, { ...bundle, id: 92, 生效版本: '3.1.0', 登记编号: 'BUND-0092' }])
  saveRows('chunk', [...allRows().chunk, { ...chunk, id: 92, 生效版本: '3.1.0', 登记编号: 'CHUN-0092' }])

  const doc2 = JSON.stringify({
    source: 'prod-asset-manifest@3.1.0',
    releaseVersion: '3.1.0',
    bundleName: 'rel-bundle',
    entries: [
      { resourcePath: '/static/a.js', stage: '工作台首开', entryLabel: 'a', entryUrl: 'https://example.com/a', expectedVersion: '3.1.0', present: true },
    ],
  })
  const second = importRecheck(doc2, 'field-z')
  check('对进行中复核再次导入被拒绝（不换领）', !second.ok && second.message.includes('不能把已领用'), second.message)

  const view = getRecheckView(first.id!)!
  check('复核仍锁定 3.0.0', view.pinnedVersion === '3.0.0', view.pinnedVersion)
  check('检测到更新发行 3.1.0 并仅作提示', view.laterVersions.includes('3.1.0'), JSON.stringify(view.laterVersions))
  check('复核数量未增加（仍是同一份）', recheckViews().filter((v) => String(v.row['关联捆包']).includes('rel-bundle')).length === 1)

  // 撤回/完成后才能对新发行另开复核
  const withdraw = runRecheckAction(first.id!, '撤回记录')
  check('撤回旧复核成功', withdraw.ok, withdraw.message)
  const afterWithdraw = importRecheck(doc2, 'field-z')
  check('旧复核终结后可对 3.1.0 另开复核', afterWithdraw.ok && getRecheckView(afterWithdraw.id!)!.pinnedVersion === '3.1.0', afterWithdraw.message)
}

console.log('场景 3：资源捆包确认被待复核清单挂起（回写联动）')
resetAll()
{
  // product-detail 上挂着进行中的 RECH-0001
  const summary = bundleRecheckSummary('product-detail')
  check('捆包工作台能读到进行中复核回写', summary.some((s) => s.code === 'RECH-0001'), JSON.stringify(summary.map((s) => s.code)))
  const target = allRows().bundle.find((b) => b['捆包名称'] === 'product-detail')!
  const blocked = runAction('bundle', Number(target.id), '确认捆包')
  check('存在进行中复核时确认捆包被挂起', !blocked.ok && blocked.message.includes('生产资产复核'), blocked.message)

  // 终结该复核后捆包可确认
  const r1 = allRows().recheck.find((r) => r['复核编号'] === 'RECH-0001')!
  // 先满足完成前提：补全剖面证据并复测
  runAction('chunk', Number(allRows().chunk.find((c) => c['所属捆包'] === 'product-detail')!.id), '确认分片')
  const rv = getRecheckView(Number(r1.id))!
  const sec = rv.entries.find((e) => e.stage === '图册剖面')!
  markRecheckEntry(Number(r1.id), sec.resourcePath, '通过')
  const finished = runRecheckAction(Number(r1.id), '完成复核')
  check('补全并复测后复核完成', finished.ok, finished.message)
  const nowConfirm = runAction('bundle', Number(target.id), '确认捆包')
  check('复核终结后捆包确认放行', nowConfirm.ok, nowConfirm.message)
}

console.log('场景 4：清单标注缺失资产（present=false）被单独阻塞')
resetAll()
{
  const bundle = { id: 93, status: '草稿', pending: true, abnormal: false, 捆包名称: 'partial-bundle', 文件数量: 5, 总体积: '0.8MB', 登记编号: 'BUND-0093', 负责人: 'z', 生效版本: '4.0.0', 附注: '' }
  saveRows('bundle', [...allRows().bundle, bundle])
  const chunk = { id: 93, status: '已确认', pending: false, abnormal: false, 分片编号: 'CHUN-0093', 所属捆包: 'partial-bundle', 分片尺寸: '64KB', 登记编号: 'CHUN-0093', 负责人: 'z', 生效版本: '4.0.0', 附注: '' }
  saveRows('chunk', [...allRows().chunk, chunk])
  const doc = JSON.stringify({
    source: 'manifest@4.0.0',
    releaseVersion: '4.0.0',
    bundleName: 'partial-bundle',
    entries: [
      { resourcePath: '/static/ok.js', stage: '工作台首开', entryLabel: 'ok', entryUrl: 'https://example.com/ok', expectedVersion: '4.0.0', present: true },
      { resourcePath: '/static/missing.chunk.js', stage: '图册剖面', entryLabel: 'missing', entryUrl: 'https://example.com/missing', expectedVersion: '4.0.0', present: false },
    ],
  })
  const res = importRecheck(doc, 'field-z')
  check('含缺失资产的清单可导入但标记阻塞', res.ok && res.blocked === 1, res.message)
  const view = getRecheckView(res.id!)!
  const missing = view.entries.find((e) => e.resourcePath === '/static/missing.chunk.js')!
  check('缺失资产入口阻塞且原因指向证据补全', missing.liveStatus === '阻塞' && missing.blockReason!.includes('缺失'), missing.blockReason ?? '')
  const start = runRecheckAction(res.id!, '发起复测')
  check('仍有可复测入口时可发起（首开）', start.ok, start.message)
}

console.log('场景 5：非法清单与退回重测')
resetAll()
{
  const badJson = importRecheck('{not json', 'z')
  check('非 JSON 清单被拒绝', !badJson.ok && badJson.message.includes('JSON'), badJson.message)
  const badStage = importRecheck(JSON.stringify({
    source: 's', releaseVersion: '1.0.0', bundleName: 'vendor-utils',
    entries: [{ resourcePath: '/x.js', stage: '未知阶段', entryLabel: 'x', entryUrl: 'https://e.com/x', expectedVersion: '1.0.0', present: true }],
  }), 'z')
  check('非法阶段被拒绝', !badStage.ok && badStage.message.includes('阶段'), badStage.message)
  const unknownBundle = importRecheck(JSON.stringify({
    source: 's', releaseVersion: '1.0.0', bundleName: 'ghost-bundle',
    entries: [{ resourcePath: '/x.js', stage: '工作台首开', entryLabel: 'x', entryUrl: 'https://e.com/x', expectedVersion: '1.0.0', present: true }],
  }), 'z')
  check('不存在的捆包被拒绝', !unknownBundle.ok && unknownBundle.message.includes('不存在'), unknownBundle.message)

  // 退回重测：RECH-0002 一个入口登记后退回
  const r2 = allRows().recheck.find((r) => r['复核编号'] === 'RECH-0002')!
  const path = '/static/search.js'
  markRecheckEntry(Number(r2.id), path, '不通过')
  let v = getRecheckView(Number(r2.id))!
  check('登记后该入口已完成', v.entries.find((e) => e.resourcePath === path)!.liveStatus === '已完成')
  const reset = resetRecheckEntry(Number(r2.id), path)
  check('退回重测成功', reset.ok, reset.message)
  v = getRecheckView(Number(r2.id))!
  check('退回后入口恢复待复测且清空结论', v.entries.find((e) => e.resourcePath === path)!.liveStatus === '待复测' && v.entries.find((e) => e.resourcePath === path)!.outcome === '')
}

console.log('场景 6：分片证据变化后，进行中复核的存储汇总被实时回写')
resetAll()
{
  // RECH-0001（product-detail）初始阻塞 1；确认其剖面分片后，存储行的阻塞数应回写为 0
  const r1 = allRows().recheck.find((r) => r['复核编号'] === 'RECH-0001')!
  check('回写前存储阻塞数为 1', String(r1['阻塞入口']) === '1', String(r1['阻塞入口']))
  const targetChunk = allRows().chunk.find((c) => c['所属捆包'] === 'product-detail')!
  const confirm = runAction('chunk', Number(targetChunk.id), '确认分片')
  check('确认分片触发证据联动', confirm.ok, confirm.message)
  const synced = allRows().recheck.find((r) => r['复核编号'] === 'RECH-0001')!
  check('回写后存储阻塞数变为 0', String(synced['阻塞入口']) === '0', String(synced['阻塞入口']))
  check('回写后证据状态为可复测', String(synced['证据状态']) === '可复测', String(synced['证据状态']))
  check('回写后待复核入口数为 1（剖面解锁）', String(synced['待复核入口']) === '1', String(synced['待复核入口']))
  check('阻塞清除后 abnormal 回写为 false', synced.abnormal === false, String(synced.abnormal))
  check('种子中带阻塞的 RECH-0001 初始 abnormal 为 true', r1.abnormal === true, String(r1.abnormal))
}

console.log('场景 7：示例清单生成与列表/概览统计')
resetAll()
{
  const sample = sampleRecheckChecklist('vendor-utils', '1.2.0')
  const res = importRecheck(sample, 'field-demo')
  check('示例清单可直接导入', res.ok, res.message)
  const list = listEntries('recheck')
  check('复核列表可读且总数增加', list.total >= 3, `实际 ${list.total}`)
  const aggs = recheckViews().reduce((acc, v) => {
    acc.actionable += v.counts.actionable
    acc.blocked += v.counts.blocked
    return acc
  }, { actionable: 0, blocked: 0 })
  check('跨复核聚合统计可计算', aggs.actionable >= 0 && aggs.blocked >= 0, JSON.stringify(aggs))
}

console.log(`\n结果：${pass} 通过，${fail} 失败`)
if (fail > 0) process.exit(1)
