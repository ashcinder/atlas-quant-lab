import { ColorType, type IChartApi } from 'lightweight-charts'

export function bindChartTheme(chart: IChartApi) {
  const apply = () => {
    const light = ['white', 'mist', 'light'].includes(document.documentElement.dataset.theme ?? '')
    const styles = getComputedStyle(document.documentElement)
    const token = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback
    const background = token('--panel', light ? '#ffffff' : '#101722')
    const grid = token('--chart-grid', light ? '#eeebe4' : '#1c2636')
    const border = token('--border-soft', light ? '#eae7e0' : '#1f2c3e')
    const hoverBorder = token('--border-strong', light ? '#c4bdb0' : '#3a4b63')
    const axisText = token('--chart-axis', light ? '#78746c' : '#8594a8')
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: background },
        textColor: axisText,
        panes: { separatorColor: border, separatorHoverColor: hoverBorder },
      },
      grid: { vertLines: { color: grid }, horzLines: { color: grid } },
      rightPriceScale: { borderColor: border },
      timeScale: { borderColor: border },
    })
  }
  apply(); window.addEventListener('atlas-appearance-change', apply)
  window.addEventListener('atlas-theme-change', apply)
  return () => {
    window.removeEventListener('atlas-appearance-change', apply)
    window.removeEventListener('atlas-theme-change', apply)
  }
}
