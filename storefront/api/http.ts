import { z } from 'zod'

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

export const errorBody = z.object({
  code: z.string(),
  message: z.string(),
  requestId: z.string(),
})

export const json = (schema: z.ZodType) => {
  const { $schema: _, ...result } = z.toJSONSchema(schema, { target: 'draft-7' })
  return result
}
export const errors = (...codes: number[]) =>
  Object.fromEntries([...codes, 500].map(code => [code, json(errorBody)]))
export const slug = z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
export const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
export const dateTime = z.iso.datetime()
