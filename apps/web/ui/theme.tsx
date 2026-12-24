// The app's theme: dark by default, light on request (D83). index.html sets
// data-theme on <html> before the first paint, from the same storage key;
// this file switches it and keeps the choice. Colours live in style.css only.
import { useSyncExternalStore } from "react"

export type Theme = "dark" | "light"

const storageKey = "egre.theme"
const listeners = new Set<() => void>()

const current = (): Theme => (document.documentElement.dataset.theme === "light" ? "light" : "dark")

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const setTheme = (theme: Theme): void => {
  document.documentElement.dataset.theme = theme
  try {
    window.localStorage.setItem(storageKey, theme)
  } catch {
    // Storage can be off (private windows): the theme still switches for this visit.
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", token("bg"))
  for (const listener of listeners) listener()
}

export const useTheme = (): Theme => useSyncExternalStore(subscribe, current)

// A colour token of the theme in use, as style.css defines it.
export const token = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim()

// Clerk's sign-in screens in the same colours (D79): its appearance
// variables, read from the tokens of the theme in use. Call it while
// rendering under useTheme, so a switch reads the new tokens.
export const clerkVariables = () => ({
  colorBackground: token("panel"),
  colorForeground: token("text"),
  colorMutedForeground: token("muted"),
  colorMuted: token("panel-2"),
  colorPrimary: token("accent"),
  colorPrimaryForeground: token("on-accent"),
  colorDanger: token("owes"),
  colorNeutral: token("text"),
  colorInput: token("input"),
  colorInputForeground: token("text"),
  colorBorder: token("line-strong"),
  colorRing: token("accent"),
  fontFamily: "inherit",
  borderRadius: "6px",
})

const Sun = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
    <circle cx="8" cy="8" r="3" />
    <path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3.05 3.05l1.06 1.06M11.89 11.89l1.06 1.06M3.05 12.95l1.06-1.06M11.89 4.11l1.06-1.06" strokeLinecap="round" />
  </svg>
)

const Moon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
    <path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z" strokeLinejoin="round" />
  </svg>
)

// Sun in the dark theme (to go light), moon in the light one.
export const ThemeToggle = () => {
  const theme = useTheme()
  const next: Theme = theme === "dark" ? "light" : "dark"
  return (
    <button type="button" className="icon-button" aria-label={`Switch to ${next} theme`} onClick={() => setTheme(next)}>
      {theme === "dark" ? <Sun /> : <Moon />}
    </button>
  )
}
