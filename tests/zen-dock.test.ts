import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ZEN_DOCK_POSITION,
  ZEN_DOCK_COLLAPSED,
  ZEN_DOCK_EXPANDED,
  clampDockFraction,
  sanitizeDockPosition,
  zenDockFractions,
  zenDockRect
} from '../src/shared/zen-dock'

const windowBounds = { x: 100, y: 50, width: 1440, height: 900 }

describe('movable Zen dock geometry', () => {
  it('starts flush on the left at 42% of the available height', () => {
    const rect = zenDockRect(windowBounds, false, DEFAULT_ZEN_DOCK_POSITION)
    expect(rect.x).toBe(windowBounds.x)
    expect(rect.y).toBe(windowBounds.y + Math.round(0.42 * (900 - ZEN_DOCK_COLLAPSED.height)))
    expect(rect.width).toBe(ZEN_DOCK_COLLAPSED.width)
    expect(rect.height).toBe(ZEN_DOCK_COLLAPSED.height)
  })

  it('keeps both the handle and the expanded panel inside the window', () => {
    for (const expanded of [false, true]) {
      for (const position of [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 0.73, y: 0.18 },
        { x: -4, y: 9 }
      ]) {
        const rect = zenDockRect(windowBounds, expanded, position)
        expect(rect.x).toBeGreaterThanOrEqual(windowBounds.x)
        expect(rect.y).toBeGreaterThanOrEqual(windowBounds.y)
        expect(rect.x + rect.width).toBeLessThanOrEqual(windowBounds.x + windowBounds.width)
        expect(rect.y + rect.height).toBeLessThanOrEqual(windowBounds.y + windowBounds.height)
      }
    }
    expect(zenDockRect(windowBounds, true, { x: 1, y: 1 }).width).toBe(ZEN_DOCK_EXPANDED.width)
  })

  it('round-trips a dragged position into size-independent fractions', () => {
    const expandedRect = zenDockRect(windowBounds, true, { x: 0.6, y: 0.25 })
    const fractions = zenDockFractions(windowBounds, expandedRect)
    expect(fractions.x).toBeCloseTo(0.6, 2)
    expect(fractions.y).toBeCloseTo(0.25, 2)

    const collapsedRect = zenDockRect(windowBounds, false, fractions)
    const restored = zenDockFractions(windowBounds, collapsedRect)
    expect(restored.x).toBeCloseTo(fractions.x, 2)
    expect(restored.y).toBeCloseTo(fractions.y, 2)
  })

  it('sanitizes corrupt persisted positions', () => {
    expect(clampDockFraction(Number.NaN, 0.42)).toBe(0.42)
    expect(sanitizeDockPosition(null)).toEqual(DEFAULT_ZEN_DOCK_POSITION)
    expect(sanitizeDockPosition({ x: 4, y: -2 })).toEqual({ x: 1, y: 0 })
    expect(sanitizeDockPosition({ x: '0.5', y: 0.3 })).toEqual({ x: 0, y: 0.3 })
  })

  it('handles a window smaller than the dock without negative geometry', () => {
    const tiny = { x: 0, y: 0, width: 20, height: 20 }
    expect(zenDockRect(tiny, false, { x: 1, y: 1 })).toEqual({ x: 0, y: 0, width: 46, height: 46 })
    expect(zenDockFractions(tiny, { x: 0, y: 0, width: 46, height: 46 })).toEqual({
      x: 0,
      y: DEFAULT_ZEN_DOCK_POSITION.y
    })
  })
})
