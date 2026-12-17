import type { CSSProperties } from 'react'

export const theme = {
  bgBase: 'var(--dsw-alias-bg-base)',
  bgLayer1: 'var(--dsw-alias-bg-layer-1)',
  bgLayer2: 'var(--dsw-alias-bg-layer-2)',
  interactiveHover: 'var(--dsw-alias-interactive-bg-hover)',
  interactiveActive: 'var(--dsw-alias-interactive-bg-active)',
  border: 'var(--dsw-alias-border-l2)',
  borderSubtle: 'var(--dsw-alias-border-l1)',
  textPrimary: 'var(--dsw-alias-label-primary)',
  textSecondary: 'var(--dsw-alias-label-secondary)',
  textOnColor: 'var(--dsw-alias-label-on-color, #ffffff)',
  accent: 'var(--dsw-alias-state-business-primary)',
  accentSoft:
    'var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent))',
  accentBorder: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 45%, transparent)',
  success: 'var(--dsw-alias-state-success-primary)',
  warning: 'var(--dsw-alias-state-warn-primary)',
  warningSoft:
    'var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent))',
  error: 'var(--dsw-alias-state-error-primary)',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as const

export const badgeStyle = (color: string): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 7px',
  borderRadius: '999px',
  fontSize: '11px',
  fontWeight: 600,
  color,
  backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)`,
  border: `1px solid color-mix(in srgb, ${color} 45%, transparent)`,
})

export const buttonStyle = (
  active = false,
  variant: 'pill' | 'primary' = 'pill',
): CSSProperties => {
  const base: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '6px',
    padding: '5px 11px',
    borderRadius: '6px',
    fontSize: '12px',
    cursor: 'pointer',
    transition: 'background-color 150ms ease, color 150ms ease, border-color 150ms ease',
  }

  if (variant === 'primary') {
    return {
      ...base,
      fontWeight: 600,
      border: `1px solid ${theme.accent}`,
      backgroundColor: theme.accent,
      color: theme.textOnColor,
    }
  }

  if (active) {
    return {
      ...base,
      fontWeight: 600,
      border: `1px solid ${theme.accentBorder}`,
      backgroundColor: theme.accentSoft,
      color: theme.accent,
    }
  }

  return {
    ...base,
    fontWeight: 500,
    border: `1px solid ${theme.border}`,
    backgroundColor: 'transparent',
    color: theme.textSecondary,
  }
}
