import { useSyncExternalStore } from 'react'

export interface WindowSize {
  width: number
  height: number
}

let currentSize: WindowSize =
  typeof window !== 'undefined'
    ? { width: window.innerWidth, height: window.innerHeight }
    : { width: 1280, height: 800 }

const listeners = new Set<() => void>()
let rafId: number | null = null
let attached = false

function flushResize(): void {
  rafId = null
  const width = window.innerWidth
  const height = window.innerHeight
  if (width === currentSize.width && height === currentSize.height) return
  currentSize = { width, height }
  for (const listener of listeners) listener()
}

function handleResize(): void {
  if (rafId !== null) return
  rafId = requestAnimationFrame(flushResize)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!attached && typeof window !== 'undefined') {
    attached = true
    window.addEventListener('resize', handleResize, { passive: true })
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && attached && typeof window !== 'undefined') {
      attached = false
      window.removeEventListener('resize', handleResize)
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
    }
  }
}

function getSnapshot(): WindowSize {
  return currentSize
}

/** Live window content size (rAF-throttled, shared across all consumers). */
export function useWindowSize(): WindowSize {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Boolean threshold subscription so consumers only re-render when crossing minWidth. */
export function useIsWideEnough(minWidth: number): boolean {
  return useSyncExternalStore(
    subscribe,
    () => currentSize.width >= minWidth,
    () => currentSize.width >= minWidth
  )
}
