export type ThemeVars = Record<string, string>

export function applyTheme(theme: ThemeVars | null): void {
  if (!theme || typeof document === 'undefined') return
  const root = document.documentElement
  for (const [key, value] of Object.entries(theme)) {
    if (value) {
      root.style.setProperty(key, value)
    }
  }
}

export async function initThemeSync(): Promise<() => void> {
  applyTheme(await window.api.theme.get())
  return window.api.theme.onChange(applyTheme)
}