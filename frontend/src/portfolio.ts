export function manualWeightError(weights: number[]): string | null {
  if (weights.some(value => !Number.isFinite(value) || value < 0 || value > 1)) {
    return '每项目标权重须在 0% 至 100% 之间'
  }
  const total = weights.reduce((sum, value) => sum + value, 0)
  if (total === 0) return '目标权重不能全部为零'
  return Math.abs(total - 1) > 1e-9 ? '目标权重合计须为 100%，请先归一化' : null
}

export function normalizeWeightValues(weights: number[]): number[] {
  if (weights.length === 0) return []
  const clean = weights.map((weight) => Math.max(0, Number.isFinite(weight) ? weight : 0))
  const total = clean.reduce((sum, weight) => sum + weight, 0)
  const rawUnits = clean.map((weight) => total > 0 ? weight / total * 1_000 : 1_000 / weights.length)
  const units = rawUnits.map(Math.floor)
  const remainder = 1_000 - units.reduce((sum, value) => sum + value, 0)
  const priority = rawUnits
    .map((value, index) => ({ index, fraction: value - units[index] }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index)
  for (let index = 0; index < remainder; index += 1) units[priority[index % priority.length].index] += 1
  return units.map((value) => value / 1_000)
}
