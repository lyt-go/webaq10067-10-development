<template>
  <section class="page recheck-page" data-module="recheck">
    <header class="page-head">
      <div>
        <h2>生产资产复核</h2>
        <p class="page-desc">
          导入真实生产资产复核清单，结论回写资源捆包的待复核清单；现场工程师按可验证入口发起浏览器复测。
          复核领用即锁定发行，剖面分片缺件在点击前挂起，不把已领用申请换成另一个发行。
        </p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-import" type="button" @click="openImport">导入复核清单</button>
        <button class="btn ghost" data-testid="reset-module" type="button" @click="resetData">重置数据</button>
      </div>
    </header>

    <div class="stat-row">
      <article class="stat-card"><span class="stat-label">资产复核总数</span><strong class="stat-value">{{ stats.total }}</strong></article>
      <article class="stat-card"><span class="stat-label">进行中复核</span><strong class="stat-value">{{ stats.open }}</strong></article>
      <article class="stat-card"><span class="stat-label">待复测入口</span><strong class="stat-value">{{ stats.actionable }}</strong></article>
      <article class="stat-card"><span class="stat-label">证据阻塞入口</span><strong class="stat-value">{{ stats.blocked }}</strong></article>
      <article class="stat-card"><span class="stat-label">已完成入口</span><strong class="stat-value">{{ stats.done }}</strong></article>
    </div>

    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th v-for="column in meta.fields" :key="column">{{ column }}</th>
            <th>当前状态</th>
            <th>可执行动作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="view in views" :key="String(view.row.id)" :data-testid="`row-${view.row.id}`" :data-status="String(view.row.status)">
            <td v-for="column in meta.fields" :key="column">{{ cellValue(view, column) }}</td>
            <td>{{ view.row.status }}</td>
            <td class="row-actions">
              <button class="link" type="button" :data-testid="`detail-${view.row.id}`" @click="openDetail(view.row.id)">
                查看入口清单
              </button>
              <button
                class="link"
                type="button"
                :data-testid="`start-${view.row.id}`"
                :disabled="!view.canStart"
                :title="view.startBlockReason ?? ''"
                @click="doAction(view.row.id, '发起复测')"
              >
                发起复测
              </button>
              <button
                class="link"
                type="button"
                :data-testid="`finish-${view.row.id}`"
                :disabled="!view.canFinish"
                :title="view.finishBlockReason ?? ''"
                @click="doAction(view.row.id, '完成复核')"
              >
                完成复核
              </button>
              <button class="link" type="button" :data-testid="`withdraw-${view.row.id}`" @click="doAction(view.row.id, '撤回记录')">
                撤回记录
              </button>
            </td>
          </tr>
          <tr v-if="!views.length">
            <td :colspan="meta.fields.length + 2" class="empty-state">暂无资产复核，请先导入一份真实生产资产复核清单</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="message" class="recheck-message" :class="messageOk ? 'ok' : 'err'" data-testid="recheck-message">
      {{ message }}
    </div>

    <!-- 导入清单弹窗 -->
    <div v-if="showImport" class="modal-backdrop" data-testid="import-modal">
      <form class="modal import-modal" @submit.prevent="submitImport">
        <h3>导入生产资产复核清单</h3>
        <p class="modal-hint">
          粘贴真实发行的生产资产清单 JSON（source / releaseVersion / bundleName / entries）。
          同一捆包存在进行中的复核时会拒绝换领，新发行不会替换已锁定的复核。
        </p>
        <label class="create-field">
          <span>现场工程师</span>
          <input v-model="owner" data-testid="import-owner" placeholder="负责人，如 field-lisi" />
        </label>
        <label class="create-field">
          <span>清单 JSON</span>
          <textarea
            v-model="importText"
            data-testid="import-text"
            rows="14"
            spellcheck="false"
            placeholder='{"source":"prod-asset-manifest@1.2.1","releaseVersion":"1.2.1","bundleName":"product-detail","entries":[...]}'
          ></textarea>
        </label>
        <div class="page-actions">
          <button class="btn" type="button" data-testid="load-sample" @click="loadSample">载入示例清单</button>
          <button class="btn" type="button" @click="showImport = false">取消</button>
          <button class="btn primary" data-testid="submit-import" type="submit" :disabled="importing">
            {{ importing ? '导入中…' : '确认导入' }}
          </button>
        </div>
      </form>
    </div>

    <!-- 入口明细弹窗：重新打开即实时重算每个入口的前提与状态 -->
    <div v-if="activeView" class="modal-backdrop" data-testid="detail-modal" @click.self="closeDetail">
      <div class="modal detail-modal">
        <h3>复核入口清单 · {{ String(activeView.row['复核编号']) }}</h3>
        <dl class="detail-meta">
          <div><dt>关联捆包</dt><dd>{{ activeView.row['关联捆包'] }}</dd></div>
          <div><dt>锁定发行版本</dt><dd>{{ activeView.pinnedVersion }}</dd></div>
          <div><dt>复核状态</dt><dd>{{ activeView.row.status }}</dd></div>
          <div><dt>证据状态</dt><dd>{{ activeView.evidenceState }}</dd></div>
        </dl>

        <div v-if="activeView.laterVersions.length" class="version-warning" data-testid="version-warning">
          检测到该捆包已出现更新发行 {{ activeView.laterVersions.join('、') }}。
          本复核已领用发行 {{ activeView.pinnedVersion }}，保持原申请不换领；新发行请另开复核。
        </div>

        <div class="entry-counts">
          <span class="pill done">已完成 {{ activeView.counts.done }}</span>
          <span class="pill todo">待复测 {{ activeView.counts.actionable }}</span>
          <span class="pill blocked">阻塞 {{ activeView.counts.blocked }}</span>
        </div>

        <div class="table-scroll">
          <table class="data-table entry-table">
            <thead>
              <tr>
                <th>复测阶段</th>
                <th>可验证入口</th>
                <th>资源路径</th>
                <th>前提状态</th>
                <th>复测结论</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="entry in activeView.entries"
                :key="entry.resourcePath"
                :data-testid="`entry-${entry.resourcePath}`"
                :data-status="entry.liveStatus"
              >
                <td>{{ entry.stage }}</td>
                <td>
                  <a :href="entry.entryUrl" target="_blank" rel="noreferrer" :data-testid="`entry-url-${entry.resourcePath}`">
                    {{ entry.entryLabel }}
                  </a>
                  <small class="entry-note" v-if="entry.note">{{ entry.note }}</small>
                </td>
                <td class="mono">{{ entry.resourcePath }}</td>
                <td>
                  <span class="status-tag" :class="statusClass(entry.liveStatus)">{{ entry.liveStatus }}</span>
                  <small v-if="entry.blockReason" class="block-reason">{{ entry.blockReason }}</small>
                  <small v-else-if="entry.done && entry.doneAt" class="block-reason">复测于 {{ entry.doneAt }}</small>
                </td>
                <td>
                  <span v-if="entry.outcome" :class="entry.outcome === '通过' ? 'outcome-pass' : 'outcome-fail'">
                    {{ entry.outcome }}
                  </span>
                  <span v-else class="muted">未复测</span>
                </td>
                <td class="row-actions">
                  <template v-if="entry.actionable">
                    <button
                      class="link"
                      type="button"
                      :data-testid="`pass-${entry.resourcePath}`"
                      @click="markEntry(entry.resourcePath, '通过')"
                    >
                      登记通过
                    </button>
                    <button
                      class="link"
                      type="button"
                      :data-testid="`fail-${entry.resourcePath}`"
                      @click="markEntry(entry.resourcePath, '不通过')"
                    >
                      登记不通过
                    </button>
                  </template>
                  <button
                    v-if="entry.done"
                    class="link"
                    type="button"
                    :data-testid="`reset-${entry.resourcePath}`"
                    @click="resetEntry(entry.resourcePath)"
                  >
                    退回重测
                  </button>
                  <span v-if="entry.liveStatus === '阻塞'" class="muted">等候证据补全</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="detail-foot">
          <span v-if="activeView.finishBlockReason" class="block-reason">{{ activeView.finishBlockReason }}</span>
          <button class="btn" type="button" @click="closeDetail">关闭</button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  getRecheckView,
  importRecheck,
  markRecheckEntry,
  resetModule as resetModuleService,
  resetRecheckEntry,
  recheckViews,
  runRecheckAction,
  sampleRecheckChecklist,
} from '@/api/local-service'
import { moduleMeta } from '@/data/modules'
import type { RecheckOutcome, RecheckView as RecheckViewModel } from '@/domain/recheck'

const meta = moduleMeta('recheck')
const views = ref<RecheckViewModel[]>([])
const message = ref('')
const messageOk = ref(true)

const showImport = ref(false)
const importing = ref(false)
const importText = ref('')
const owner = ref('')

const activeId = ref<number | null>(null)
const activeView = ref<RecheckViewModel | null>(null)

const stats = computed(() => ({
  total: views.value.length,
  open: views.value.filter((view) => view.row.status === '待复核' || view.row.status === '复测中').length,
  actionable: views.value.reduce((sum, view) => sum + view.counts.actionable, 0),
  blocked: views.value.reduce((sum, view) => sum + view.counts.blocked, 0),
  done: views.value.reduce((sum, view) => sum + view.counts.done, 0),
}))

function notify(ok: boolean, text: string) {
  messageOk.value = ok
  message.value = text
}

function reload() {
  views.value = recheckViews()
  if (activeId.value === null) {
    activeView.value = null
    return
  }
  const fresh = getRecheckView(activeId.value)
  if (!fresh) {
    activeId.value = null
    activeView.value = null
    return
  }
  activeView.value = fresh
}

function openImport() {
  importText.value = ''
  message.value = ''
  showImport.value = true
}

function loadSample() {
  owner.value = owner.value || 'field-lisi'
  importText.value = sampleRecheckChecklist('common-shared', '1.3.0')
}

function submitImport() {
  importing.value = true
  try {
    const result = importRecheck(importText.value, owner.value.trim())
    notify(result.ok, result.message)
    if (result.ok) {
      showImport.value = false
      if (result.id !== undefined) activeId.value = result.id
    }
    reload()
  } catch (error) {
    notify(false, error instanceof Error ? error.message : '导入失败')
  } finally {
    importing.value = false
  }
}

function doAction(id: number, action: string) {
  const result = runRecheckAction(id, action)
  notify(result.ok, result.message)
  reload()
}

function openDetail(id: number) {
  activeId.value = id
  message.value = ''
  reload()
}

function closeDetail() {
  activeId.value = null
  activeView.value = null
}

function markEntry(resourcePath: string, outcome: RecheckOutcome) {
  if (activeId.value === null) return
  const result = markRecheckEntry(activeId.value, resourcePath, outcome)
  notify(result.ok, result.message)
  reload()
}

function resetEntry(resourcePath: string) {
  if (activeId.value === null) return
  const result = resetRecheckEntry(activeId.value, resourcePath)
  notify(result.ok, result.message)
  reload()
}

function statusClass(status: string) {
  if (status === '已完成') return 'st-done'
  if (status === '待复测') return 'st-todo'
  return 'st-blocked'
}

// 动态汇总列实时取值：证据可能在复核进行中被外部（如分片确认）改变，重开即反映最新前提。
function cellValue(view: RecheckViewModel, column: string): string | number {
  if (column === '证据状态') return view.evidenceState
  if (column === '待复核入口') return view.counts.actionable
  if (column === '已完成入口') return view.counts.done
  if (column === '阻塞入口') return view.counts.blocked
  return (view.row[column] as string | number) ?? '-'
}

function resetData() {
  if (!confirm('确认重置生产资产复核所有数据？')) return
  resetModuleService('recheck')
  activeId.value = null
  reload()
}

onMounted(reload)
</script>

<style scoped>
.recheck-message {
  margin-top: 12px;
  padding: 10px 14px;
  border-radius: 8px;
  font-size: 13px;
}
.recheck-message.ok { background: #e7f6ec; color: #1d6f3c; border: 1px solid #b7e0c4; }
.recheck-message.err { background: #fdeceb; color: #b42318; border: 1px solid #f3c6c2; }
.import-modal textarea {
  width: 100%;
  font-family: "IBM Plex Mono", monospace;
  font-size: 12px;
  border: 1px solid #9eafa4;
  border-radius: 6px;
  padding: 10px;
  resize: vertical;
}
.modal-hint { font-size: 12px; color: var(--muted); margin: 0 0 12px; line-height: 1.6; }
.detail-modal { width: min(960px, 100%); }
.detail-meta {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin: 0 0 12px;
}
.detail-meta dt { font-size: 12px; color: var(--muted); }
.detail-meta dd { margin: 2px 0 0; font-size: 13px; }
.version-warning {
  background: #fff7e6;
  border: 1px solid #f0c987;
  color: #9a6700;
  border-radius: 8px;
  padding: 10px 14px;
  font-size: 13px;
  margin-bottom: 12px;
}
.entry-counts { display: flex; gap: 8px; margin-bottom: 12px; }
.pill { border-radius: 999px; padding: 3px 12px; font-size: 12px; }
.pill.done { background: #e7f6ec; color: #1d6f3c; }
.pill.todo { background: #e8f0fe; color: #1f6feb; }
.pill.blocked { background: #fdeceb; color: #b42318; }
.status-tag { border-radius: 6px; padding: 2px 8px; font-size: 12px; white-space: nowrap; }
.st-done { background: #e7f6ec; color: #1d6f3c; }
.st-todo { background: #e8f0fe; color: #1f6feb; }
.st-blocked { background: #fdeceb; color: #b42318; }
.block-reason { display: block; color: #b45309; font-size: 12px; margin-top: 4px; max-width: 220px; }
.entry-note { display: block; color: var(--muted); font-size: 11px; margin-top: 2px; }
.mono { font-family: "IBM Plex Mono", monospace; font-size: 12px; }
.muted { color: var(--muted); }
.outcome-pass { color: #1d6f3c; font-weight: 600; }
.outcome-fail { color: #b42318; font-weight: 600; }
.entry-table a { color: var(--brand); }
.detail-foot { display: flex; justify-content: space-between; align-items: center; margin-top: 14px; }
.btn:disabled, .link:disabled { opacity: 0.45; cursor: not-allowed; }
</style>
