/** Pure geometry for the movable Zen control dock (DIPs + normalized fractions). */

export interface ZenDockPosition {
  x: number
  y: number
}

export interface ZenDockRect extends ZenDockPosition {
  width: number
  height: number
}

export const ZEN_DOCK_COLLAPSED = { width: 46, height: 46 }
export const ZEN_DOCK_EXPANDED = { width: 236, height: 412 }
/** Flush against the left edge, 42% down the available vertical range (matches mobile). */
export const DEFAULT_ZEN_DOCK_POSITION: ZenDockPosition = { x: 0, y: 0.42 }

export function clampDockFraction(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(1, Math.max(0, value))
}

export function sanitizeDockPosition(value: unknown): ZenDockPosition {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    x: clampDockFraction(raw['x'] as number, DEFAULT_ZEN_DOCK_POSITION.x),
    y: clampDockFraction(raw['y'] as number, DEFAULT_ZEN_DOCK_POSITION.y)
  }
}

/** Resolves a stored position into an on-screen rect inside the main window bounds. */
export function zenDockRect(
  bounds: ZenDockRect,
  expanded: boolean,
  position: ZenDockPosition
): ZenDockRect {
  const size = expanded ? ZEN_DOCK_EXPANDED : ZEN_DOCK_COLLAPSED
  const maxX = Math.max(0, bounds.width - size.width)
  const maxY = Math.max(0, bounds.height - size.height)
  return {
    x: bounds.x + Math.round(clampDockFraction(position.x, 0) * maxX),
    y: bounds.y + Math.round(clampDockFraction(position.y, 0.42) * maxY),
    width: size.width,
    height: size.height
  }
}

/** Converts the dock's current rect back into normalized, size-independent fractions. */
export function zenDockFractions(bounds: ZenDockRect, rect: ZenDockRect): ZenDockPosition {
  const maxX = Math.max(0, bounds.width - rect.width)
  const maxY = Math.max(0, bounds.height - rect.height)
  return {
    x: maxX > 0 ? clampDockFraction((rect.x - bounds.x) / maxX, 0) : 0,
    y: maxY > 0 ? clampDockFraction((rect.y - bounds.y) / maxY, 0.42) : DEFAULT_ZEN_DOCK_POSITION.y
  }
}
