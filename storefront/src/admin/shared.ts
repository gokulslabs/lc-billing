import { ApiError } from '../phase1-api'

export type StaffUser = { id: string; email: string; role: 'admin' | 'inventory' | 'viewer' }
export const notice = (error: unknown) => error instanceof ApiError ? error.message : 'The service is unavailable. Try again shortly.'
export const send = (data: unknown, method = 'POST'): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
})
