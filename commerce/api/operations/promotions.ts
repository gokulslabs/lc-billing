import { eq, sql } from 'drizzle-orm'
import type { Transaction } from '../customer/routes.js'
import { HttpError } from '../http.js'
import { promotions } from './schema.js'

export const proportional = (amount: number, part: number, total: number) => total === 0 ? 0 : Number(BigInt(amount) * BigInt(part) / BigInt(total))
export async function checkoutDiscount(tx: Transaction, code: string, email: string,
  items: { skuId: string; slug: string; collection: string; quantity: number; unitPaise: number; onSale: boolean }[]) {
  const invalid = () => new HttpError(409,'PROMOTION_UNAVAILABLE','This code is unavailable for the selected pieces or order')
  const [record] = await tx.select().from(promotions).where(eq(promotions.code,code))
  if (!record?.active || Date.parse(record.rules.startsAt)>Date.now() || Date.parse(record.rules.endsAt)<=Date.now()) throw invalid()
  const r = record.rules
  const {rows:[usage]} = await tx.execute<{used:string; repeated:boolean}>(sql`select count(*) as used,
    coalesce(bool_or(lower(snapshot->>'email')=${email}),false) as repeated from customer_orders where snapshot->'promotion'->>'id'=${record.id}`)
  if (Number(usage.used)>=r.limit || usage.repeated) throw invalid()
  const eligible = items.filter(item => !item.onSale && ((!r.products.length && !r.collections.length) || r.products.includes(item.slug) || r.collections.includes(item.collection)))
  const subtotal = eligible.reduce((sum,item)=>sum+item.quantity*item.unitPaise,0)
  if (subtotal===0 || subtotal<r.minimumPaise) throw invalid()
  const discount = Math.min(subtotal,r.kind==='fixed'?r.value:proportional(subtotal,r.value,10000))
  if (!discount) throw invalid()
  let previous=0
  const lines=new Map<string,number>()
  for (const item of eligible) {
    const next=previous+item.quantity*item.unitPaise
    lines.set(item.skuId,proportional(discount,next,subtotal)-proportional(discount,previous,subtotal))
    previous=next
  }
  return { discount, lines, promotion:{id:record.id,code,kind:r.kind,value:r.value,expiresAt:r.endsAt} }
}
