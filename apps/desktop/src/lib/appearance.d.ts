export type ColorScheme = "light" | "dark"

export type MacosTitlebarState = {
  zoom: number
  fullscreen: boolean
}

declare global {
  interface Window {
    __GIT_NAV_TRANSLUCENT__?: boolean
    __GIT_NAV_MACOS_TITLEBAR__?: boolean
    __GIT_NAV_TITLEBAR_STATE__?: MacosTitlebarState
  }
}
