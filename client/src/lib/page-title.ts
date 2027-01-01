import { PRODUCT_IDENTITY } from '@bookorbit/types'

export const APP_TITLE = PRODUCT_IDENTITY.name

export function formatPageTitle(leaf: string | null | undefined): string {
  const trimmed = (leaf ?? '').trim()
  if (!trimmed) return APP_TITLE
  return `${trimmed} · ${APP_TITLE}`
}
