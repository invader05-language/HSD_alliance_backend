export const BAIZE_CENTER_SLUG = 'baize-development' as const

export type BaizeDirection =
  | 'HARMONYOS_DEVELOPMENT'
  | 'BACKEND_ARCHITECTURE'
  | 'AIGC_LARGE_MODEL'
  | 'UI_UX_DESIGN'
  | 'EMBEDDED_DEVELOPMENT'

export const BAIZE_DIRECTION_CODES: readonly BaizeDirection[] = [
  'HARMONYOS_DEVELOPMENT',
  'BACKEND_ARCHITECTURE',
  'AIGC_LARGE_MODEL',
  'UI_UX_DESIGN',
  'EMBEDDED_DEVELOPMENT',
]

export function isBaizeDirection(value: string): value is BaizeDirection {
  return (BAIZE_DIRECTION_CODES as readonly string[]).includes(value)
}
