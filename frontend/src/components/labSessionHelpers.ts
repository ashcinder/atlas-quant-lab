import type { LabBacktestSettings, LabDraft, LabRunSummary } from '../lab-strategy-types'

export const message = (reason: unknown, fallback: string) => reason instanceof Error ? reason.message : fallback
export const draftOf = (draft: LabDraft): LabDraft => draft.kind === 'multi_python'
  ? { kind: draft.kind, name: draft.name, language: draft.language, source: draft.source, settings: draft.settings, ...(draft.package_b64 ? { package_b64: draft.package_b64 } : {}) }
  : { name: draft.name, language: draft.language, source: draft.source, settings: draft.settings }
export const labRoute = () => window.location.hash.split('?')[0]
export const nativeDraft = (draft: LabDraft) => draft.kind !== 'multi_python' || draft.settings.engine_id === 'rqalpha'

export type SingleRunSnapshot = { settings: LabBacktestSettings; source_sha256?: string; source?: string; historical?: boolean }
export type HistoryBatch = { key: string; first: LabRunSummary; rows: LabRunSummary[] }
export function snapshotSettings(settings: LabBacktestSettings) {
  return JSON.stringify(Object.entries(settings).sort(([left], [right]) => left.localeCompare(right)))
}
export function settingsError(settings: LabDraft['settings']) {
  if (settings.start && settings.end && Date.parse(settings.start) >= Date.parse(settings.end)) return '结束时间必须晚于开始时间。'
  if (!Number.isFinite(settings.initial_capital) || settings.initial_capital <= 0) return '初始资金必须大于零。'
  if ([settings.commission_rate, settings.slippage_rate, ...('spread_rate' in settings ? [settings.spread_rate] : [])].some(value => !Number.isFinite(value) || value < 0 || value > 0.1)) return '手续费、滑点和价差须在 0% 到 10% 之间。'
  if ([settings.max_position, settings.max_participation_rate].some(value => !Number.isFinite(value) || value <= 0 || value > 1)) return '最大仓位和成交参与率须大于 0%，且不超过 100%。'
  if ('symbols' in settings && settings.engine_id === 'rqalpha') {
    if (settings.universe) return '此设置属于旧版行业策略，只能查看历史。'
    if (settings.interval !== '1d' && !settings.industry) return '分钟回测仅支持已准备的行业/题材股票池，请先选择股票池。'
    if (settings.symbols.some(symbol => symbol.endsWith('.BJ'))) return 'RQAlpha 仅支持沪深 A 股，请移除北交所标的。'
  }
  return ''
}

export const displayTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
