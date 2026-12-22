export const phase1Enabled = import.meta.env.VITE_PHASE1_API !== '0'

export async function phase1Request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiRequest('/api/v1' + path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...init,
  })
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as {
      message?: string
      [key: string]: unknown
    } | null
    throw new ApiError(
      response.status,
      error?.message ?? 'The service is unavailable. Try again shortly.',
      error,
    )
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public payload?: Record<string, unknown> | null,
  ) {
    super(message)
  }
}

let billingToken: (() => Promise<string>) | undefined
export function connectBilling(provider: () => Promise<string>) {
  billingToken = provider
}
export async function billingRequest<T>(path: '/api/products' | '/api/product-groups', init?: RequestInit): Promise<T> {
  if (!billingToken) throw Error('Sign in to Billing again.')
  const headers = new Headers(init?.headers)
  headers.set('Authorization', 'Bearer ' + await billingToken())
  if (init?.body) headers.set('Content-Type', 'application/json')
  const response = await fetch(path, { ...init, headers, redirect: 'error', cache: 'no-store' })
  const result = await response.json() as T & { error?: string }
  if (!response.ok) throw Error(result.error || 'Billing could not complete the request.')
  return result
}
export const storefrontOrigin = globalThis.location?.origin ?? ''

export async function apiRequest(url: string, init?: RequestInit) {
  if (!billingToken) return fetch(url, init)
  const dest = new URL(url, location.origin)
  if (dest.origin !== location.origin || !dest.pathname.startsWith('/api/v1/'))
    throw Error('Invalid commerce path')
  const headers = new Headers(init?.headers)
  headers.set('Authorization', 'Bearer ' + (await billingToken()))
  return fetch(dest, { ...init, headers, redirect: 'error', credentials: 'omit', cache: 'no-store' })
}
