/**
 * ⚠️ SHARED CORE FILE — TEAM COORDINATION REQUIRED
 * Controls which edition (DBSense Business vs DBSense AI) is active.
 * Before modifying this file, WARN your teammates and confirm no one else is editing it.
 */
import { useEffect, useState } from 'react'

export const APP_VERSIONS = {
  BUSINESS: 'business',
  AI: 'ai',
  UNIFIED: 'unified',
}

const STORAGE_KEY = 'dbsense.appVersion'
const VERSION_EVENT = 'dbsense:version-change'

// Injected by Vite (`vite --mode business` / `vite --mode ai` / `VITE_APP_VERSION`)
// eslint-disable-next-line no-undef
const BUILD_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'unified'

export function isVersionLocked() {
  return BUILD_VERSION === APP_VERSIONS.BUSINESS || BUILD_VERSION === APP_VERSIONS.AI
}

export function getActiveVersion() {
  if (isVersionLocked()) return BUILD_VERSION

  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search)
    const paramVersion = params.get('version')
    if (paramVersion === APP_VERSIONS.BUSINESS || paramVersion === APP_VERSIONS.AI) {
      window.localStorage.setItem(STORAGE_KEY, paramVersion)
      return paramVersion
    }

    const saved = window.localStorage.getItem(STORAGE_KEY)
    if (saved === APP_VERSIONS.BUSINESS || saved === APP_VERSIONS.AI) {
      return saved
    }
  }

  return null // Unified mode, user chooses Business or AI on Homepage
}

export function setActiveVersion(nextVersion) {
  if (isVersionLocked() || typeof window === 'undefined') return
  if (nextVersion === APP_VERSIONS.BUSINESS || nextVersion === APP_VERSIONS.AI) {
    window.localStorage.setItem(STORAGE_KEY, nextVersion)
  } else {
    window.localStorage.removeItem(STORAGE_KEY)
  }
  window.dispatchEvent(new CustomEvent(VERSION_EVENT, { detail: nextVersion }))
}

export function useAppVersion() {
  const [version, setVersionState] = useState(() => getActiveVersion())

  useEffect(() => {
    const sync = () => setVersionState(getActiveVersion())
    window.addEventListener(VERSION_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(VERSION_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  return {
    version,
    isLocked: isVersionLocked(),
    buildVersion: BUILD_VERSION,
    setVersion: setActiveVersion,
  }
}
