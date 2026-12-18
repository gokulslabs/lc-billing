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
export const storefrontOrigin = import.meta.env.VITE_STOREFRONT_ORIGIN ?? 'http://127.0.0.1:3001'

export async function apiRequest(url: string, init?: RequestInit) {
  if (!billingToken) return fetch(url, init)
  const dest = new URL(url, location.origin)
  if (dest.origin !== location.origin || !dest.pathname.startsWith('/api/v1/'))
    throw Error('Invalid commerce path')
  const headers = new Headers(init?.headers)
  headers.set('Authorization', 'Bearer ' + (await billingToken()))
  return fetch(dest, { ...init, headers, redirect: 'error', credentials: 'omit', cache: 'no-store' })
}
