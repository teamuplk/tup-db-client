import { homedir } from 'os'
import { join } from 'path'
import { existsSync, readFileSync, watch, FSWatcher } from 'fs'
import log from 'electron-log'

export interface OmarchyTheme {
  '--tup-bg': string
  '--tup-bg-panel': string
  '--tup-bg-raised': string
  '--tup-bg-hover': string
  '--tup-border': string
  '--tup-border-strong': string
  '--tup-text': string
  '--tup-text-dim': string
  '--tup-accent': string
  '--tup-accent-dim': string
  '--tup-accent-dark': string
  '--tup-danger': string
}

const STATE_DIR = join(homedir(), '.local/state/omarchy/current')
const THEME_NAME_FILE = join(STATE_DIR, 'theme.name')
const THEME_COLORS_FILE = join(STATE_DIR, 'theme', 'colors.toml')

function toHexComponent(value: number): string {
  return Math.round(Math.max(0, Math.min(255, value)))
    .toString(16)
    .padStart(2, '0')
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16)
  ]
}

function blend(a: string, b: string, t: number): string {
  const ca = hexToRgb(a)
  const cb = hexToRgb(b)
  return `#${ca
    .map((v, i): string => toHexComponent(v + (cb[i] - v) * t))
    .join('')}`
}

function parseColorsToml(content: string): Record<string, string> {
  const colors: Record<string, string> = {}
  for (const line of content.split('\n')) {
    const match = line.match(/^([a-zA-Z0-9_]+)\s*=\s*"?(#[0-9a-fA-F]{6})"?\s*$/)
    if (match) {
      colors[match[1]] = match[2]
    }
  }
  return colors
}

function resolveThemeName(): string | null {
  try {
    const name = readFileSync(THEME_NAME_FILE, 'utf-8').trim().toLowerCase()
    return name || null
  } catch {
    return null
  }
}

function resolveColorsFile(): string | null {
  if (existsSync(THEME_COLORS_FILE)) return THEME_COLORS_FILE

  const name = resolveThemeName() || 'tokyo-night'
  const userTheme = join(homedir(), '.config/omarchy/themes', name, 'colors.toml')
  if (existsSync(userTheme)) return userTheme

  const stockTheme = join('/usr/share/omarchy/themes', name, 'colors.toml')
  if (existsSync(stockTheme)) return stockTheme

  return null
}

export function readOmarchyTheme(): OmarchyTheme | null {
  const colorsFile = resolveColorsFile()
  if (!colorsFile) return null

  let colors: Record<string, string>
  try {
    colors = parseColorsToml(readFileSync(colorsFile, 'utf-8'))
  } catch (error: any) {
    log.warn('Failed to read omarchy theme colors:', error.message)
    return null
  }

  const background = colors.background || '#1a1b26'
  const foreground = colors.foreground || colors.light_foreground || '#a9b1d6'
  const accent = colors.accent || colors.blue || colors.cyan || '#7aa2f7'
  const selection = colors.selection || '#292e42'
  const muted = colors.muted || '#414868'
  const red = colors.red || colors.bright_red || '#f42a3c'

  return {
    '--tup-bg': background,
    '--tup-bg-panel': colors.dark_background || colors.darker_background || background,
    '--tup-bg-raised': colors.lighter_background || background,
    '--tup-bg-hover': blend(background, foreground, 0.08),
    '--tup-border': selection,
    '--tup-border-strong': muted || selection,
    '--tup-text': foreground,
    '--tup-text-dim': colors.dark_foreground || muted || '#707070',
    '--tup-accent': accent,
    '--tup-accent-dim': blend(accent, background, 0.18),
    '--tup-accent-dark': blend(background, accent, 0.12),
    '--tup-danger': red
  }
}

export function startOmarchyThemeWatcher(onChange: (theme: OmarchyTheme | null) => void): () => void {
  if (!existsSync(join(STATE_DIR, 'theme'))) {
    return () => {}
  }

  let timer: NodeJS.Timeout | null = null
  let watcher: FSWatcher | null = null

  const schedule = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      try {
        onChange(readOmarchyTheme())
      } catch (error: any) {
        log.warn('Theme watcher error:', error.message)
      }
    }, 300)
  }

  try {
    watcher = watch(STATE_DIR, { persistent: false }, () => schedule())
  } catch (error: any) {
    log.warn('Failed to start omarchy theme watcher:', error.message)
    return () => {}
  }

  return () => {
    if (timer) clearTimeout(timer)
    watcher?.close()
    watcher = null
  }
}