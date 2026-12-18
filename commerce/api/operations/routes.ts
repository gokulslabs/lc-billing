import { and, desc, eq, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { staffSecurity, type staffAuth } from '../auth/routes.js'
import { requireAdmin, verifyImage } from '../catalog/admin.js'
import { customers } from '../customer/schema.js'
import type { customerRoutes } from '../customer/routes.js'
import type { Config } from '../config.js'
import type { Database } from '../db/index.js'
import { reportRange } from '../finance/contracts.js'
import { errors, HttpError, json, uuid } from '../http.js'
import { lockOrderWrites } from '../orders/service.js'
import { coupon, fittingRequest, fittingUpdate, fittingView, settings, storefront } from './contracts.js'
import { csv, customerDirectory, customerHistory, growthReport, reportCell } from './reports.js'
import { fittings, operationsAudit, promotions, shopSettings } from './schema.js'
import { canOpenIntake, currentSettings, editableOperations, publicSettings } from './settings.js'

const tags = ['Boutique operations']
const customerSecurity = [{ customerSession: [] }]
const id = z.object({ id:uuid })
const page = z.object({ search:z.string().trim().max(120).default(''), offset:z.coerce.number().int().min(0).max(100000).default(0),
  format:z.enum(['json','csv']).default('json') })
const pageQuery = z.object({ search: z.string().max(120).optional(), offset: z.string().regex(/^\d{1,6}$/).optional() })
const directoryQuery = pageQuery.extend({ filter: z.enum(['all','buyers','new']).optional(), format: z.enum(['json','csv']).optional() })
const growthQuery = reportRange.extend({ format: z.enum(['json','csv']).optional() })
const serialize = (row:typeof fittings.$inferSelect) => ({ ...row.request,id:row.id,customerId:row.customerId,status:row.status,revision:row.revision,
  slot:row.slot?.toISOString() ?? null,slotEnd:row.slotEnd?.toISOString() ?? null,expectedDate:row.expectedDate,createdAt:row.createdAt.toISOString() })
const dayInIndia = (date:Date) => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kolkata',dateStyle:'short'}).format(date)
const dbCause = (error:unknown) => (error as {cause?:{code?:string}}).cause?.code

export function operationsRoutes(app:FastifyInstance,db:Database,config:Config,auth:ReturnType<typeof staffAuth>,shop:ReturnType<typeof customerRoutes>) {
  const admin = (request:FastifyRequest) => requireAdmin(auth,request,'Boutique administration requires an administrator')
  const canEdit=()=>{ if (!editableOperations(config)) throw new HttpError(503,'OPERATIONS_PAUSED','These operations are only available on staging') }
  const staff = { tags, security:staffSecurity }
  const member = { tags, security:customerSecurity }
  app.get('/storefront',{schema:{tags,response:{200:json(storefront)}}},()=>publicSettings(db,config))
  app.get('/staff/store-settings',{schema:{...staff,response:{200:json(settings),...errors(401,403)}}},async request=>{
    await admin(request); return currentSettings(db,config)
  })
  app.put('/staff/store-settings',{bodyLimit:96*1024,schema:{...staff,body:json(settings),response:{200:json(settings),...errors(400,401,403,409,503)}}},async request=>{
    const actor=await admin(request);canEdit()
    const parsed=settings.safeParse(request.body)
    if (!parsed.success) throw new HttpError(400,'INVALID_SETTINGS','Review the store settings and policy values')
    const {revision, ...data}=parsed.data
    if (data.intakeEnabled && (!canOpenIntake(config) || config.LC_DEPLOYMENT_PROFILE === 'production' &&
      (!data.policies.finance?.invoice || !data.policies.delivery))) {
      throw new HttpError(400, 'LIVE_INTAKE_LOCKED', 'Live intake requires release authorization and approved delivery and invoice policies')
    }
    if (data.policies.checkout && !config.LC_GUEST_ORDER_SECRET || !data.policies.checkout && (data.intakeEnabled || data.policies.finance || data.policies.delivery)) {
      throw new HttpError(400,'INVALID_POLICY','Intake, finance and delivery require a saved checkout policy and a configured receipt secret')
    }
    return db.transaction(async tx=>{
      await lockOrderWrites(tx)
      await tx.execute(sql`select pg_advisory_xact_lock(727230033)`)
      const old=await currentSettings(tx,config)
      if (old.revision!==revision) throw new HttpError(409,'STALE_SETTINGS','Reload the latest store settings before saving')
      for(const image of [data.business.logo?.image, data.editorial.campaign?.image, data.editorial.campaignMobile?.image, data.editorial.promotion?.image?.image].filter(Boolean)) await verifyImage(tx,image!)
      await tx.insert(shopSettings).values({ id:1,revision:revision+1,data }).onConflictDoUpdate({target:shopSettings.id,set:{revision:revision+1,data}})
      await tx.insert(operationsAudit).values({actorId:actor.id,action:'store.settings',subject:String(revision+1),note:'Business, policies or storefront content updated'})
      return {...data, revision:revision+1}
    })
  })
  app.get('/staff/promotions',{schema:{...staff}},async request=>{
    await admin(request)
    const {rows}=await db.execute(sql`select p.id,p.code,p.rules,p.active,(select count(*)::int from customer_orders o where o.snapshot->'promotion'->>'id'=p.id::text) used from promotions p order by p.code limit 500`)
    return {items:rows}
  })
  app.put('/staff/promotions',{schema:{...staff,body:json(coupon),response:{200:json(coupon),...errors(400,401,403,404,409,503)}}},async request=>{
    const actor=await admin(request);canEdit(); const parsed=coupon.safeParse(request.body)
    if (!parsed.success) throw new HttpError(400,'INVALID_PROMOTION','Review the discount, code and validity dates')
    const {id,code,...rules}=parsed.data
    try {
      return await db.transaction(async tx=>{
        await lockOrderWrites(tx)
        const [row]=id ? await tx.update(promotions).set({code,rules,active:rules.active}).where(eq(promotions.id,id)).returning()
          : await tx.insert(promotions).values({code,rules,active:rules.active}).returning()
        if(!row) throw new HttpError(404,'PROMOTION_NOT_FOUND','Promotion was not found')
        await tx.insert(operationsAudit).values({actorId:actor.id,action:id?'promotion.edit':'promotion.create',subject:row.id,note:code})
        return {...parsed.data,id:row.id}
      })
    } catch(error) { if(dbCause(error)==='23505') throw new HttpError(409,'PROMOTION_EXISTS','That coupon code already exists'); throw error }
  })
  app.get('/staff/customer-directory',{schema:{...staff,querystring:json(directoryQuery)}},async(request,reply)=>{
    const actor=await admin(request); const result=page.extend({filter:z.enum(['all','buyers','new']).default('all')}).safeParse(request.query)
    if(!result.success) throw new HttpError(400,'INVALID_FILTER','Check the directory filter')
    const {search,offset,format,filter}=result.data
    const rows=await customerDirectory(db,search,offset,format==='csv'?1000:26,filter)
    if(format==='csv') {
      await db.insert(operationsAudit).values({actorId:actor.id,action:'customers.export',subject:filter,note:`Exported ${rows.length} directory rows`})
      return reply.type('text/csv; charset=utf-8').header('Content-Disposition','attachment; filename="customers.csv"')
      .send(csv([['Name','Email','Phone','Orders','Lifetime net collections (paise)'],...rows.map(x=>[x.name,x.email,x.phone,x.orders,x.lifetimePaise])]))
    }
    return {items:rows.slice(0,25),next:rows.length===26?offset+25:null}
  })
  app.get<{Params:{id:string}}>('/staff/customer-directory/:id',{schema:{...staff,params:json(id),querystring:json(pageQuery)}},async request=>{
    await admin(request); const query=page.safeParse(request.query)
    if(!query.success) throw new HttpError(400,'INVALID_FILTER','Check the order history filter')
    const {offset}=query.data
    const [user]=await db.select({id:customers.id,name:customers.fullName,email:customers.email,phone:customers.phone,createdAt:customers.createdAt})
      .from(customers).where(eq(customers.id,request.params.id))
    if(!user) throw new HttpError(404,'CUSTOMER_NOT_FOUND','Customer was not found')
    const orders=await customerHistory(db,user.id,offset)
    return {profile:user,orders:orders.slice(0,25),next:orders.length===26?offset+25:null}
  })
  app.get('/staff/growth-report',{schema:{...staff,querystring:json(growthQuery)}},async (request,reply)=>{
    await admin(request)
    const query=reportRange.extend({format:z.enum(['json','csv']).optional()}).safeParse(request.query)
    if(!query.success) throw new HttpError(400,'INVALID_RANGE','Choose valid report dates')
    const report=await growthReport(db,query.data.start,query.data.end)
    if(query.data.format!=='csv') return report
    const rows:(string|number|null)[][]=[['Metric','Value']]
    for (const [key,value] of Object.entries(report)) {
      if(!Array.isArray(value)) rows.push([key,reportCell(value)])
      else if(value.length) rows.push([], [key], Object.keys(value[0]), ...value.map(row=>Object.values(row).map(reportCell)))
    }
    return reply.type('text/csv; charset=utf-8').header('Content-Disposition','attachment; filename="growth-report.csv"').send(csv(rows))
  })
  app.get('/staff/operations-audit',{schema:{...staff}},async request=>{
    await admin(request); return {items:await db.select().from(operationsAudit).orderBy(desc(operationsAudit.createdAt)).limit(100)}
  })
  app.get('/customer/fittings',{schema:{...member,response:{200:json(z.object({items:z.array(fittingView)})),...errors(401)}}},async request=>{
    const owner=await shop.requireCustomer(request)
    return {items:(await db.select().from(fittings).where(eq(fittings.customerId,owner.id)).orderBy(desc(fittings.createdAt)).limit(50)).map(serialize)}
  })
  app.post('/customer/fittings',{config:{rateLimit:{max:8,timeWindow:'1 minute'}},schema:{...member,body:json(fittingRequest),response:{201:json(fittingView),...errors(400,401,429,503)}}},async(request,reply)=>{
    canEdit(); const parsed=fittingRequest.safeParse(request.body)
    if(!parsed.success || parsed.data.date<dayInIndia(new Date())) throw new HttpError(400,'INVALID_FITTING','Provide your details and a preferred date from today onward')
    const row = await db.transaction(async tx => {
      const owner = await shop.customerFor(request, tx, true)
      if (!owner) throw new HttpError(401, 'CUSTOMER_AUTH_REQUIRED', 'Sign in to your account')
      const [created] = await tx.insert(fittings).values({ customerId: owner.id, request: parsed.data }).returning()
      return created
    })
    return reply.code(201).send(serialize(row))
  })
  app.get('/staff/fittings',{schema:{...staff,querystring:json(pageQuery)}},async request=>{
    await admin(request);const query=page.safeParse(request.query)
    if(!query.success) throw new HttpError(400,'INVALID_FILTER','Check the fittings filter')
    const {offset,search}=query.data
    const rows=await db.select().from(fittings).where(sql`${search}='' or strpos(lower(${fittings.request}->>'name'),lower(${search}))>0 or strpos(lower(${fittings.status}),lower(${search}))>0`)
      .orderBy(desc(fittings.createdAt),desc(fittings.id)).limit(26).offset(offset)
    return {items:rows.slice(0,25).map(serialize),next:rows.length===26?offset+25:null}
  })
  app.put<{Params:{id:string}}>('/staff/fittings/:id',{schema:{...staff,params:json(id),body:json(fittingUpdate),response:{200:json(fittingView),...errors(400,401,403,404,409,503)}}},async request=>{
    const actor=await admin(request);canEdit();const body=fittingUpdate.safeParse(request.body)
    if(!body.success) throw new HttpError(400,'INVALID_FITTING','Check the fitting status and appointment details')
    const {status,slot,expectedDate,revision,note}=body.data
    try {
      return await db.transaction(async tx=>{
        // A single atelier calendar needs a consistent lock order for overlapping range writes.
        await tx.execute(sql`select pg_advisory_xact_lock(727230033)`)
        const [old]=await tx.select().from(fittings).where(eq(fittings.id,request.params.id)).for('update')
        if(!old) throw new HttpError(404,'FITTING_NOT_FOUND','Fitting was not found')
        if(old.revision!==revision) throw new HttpError(409,'STALE_FITTING','Reload this fitting before editing it')
        const allowed:Record<typeof status,typeof status[]>={requested:['confirmed','cancelled'],confirmed:['confirmed','in_progress','cancelled'],in_progress:['in_progress','ready','cancelled'],ready:['ready','completed','cancelled'],completed:[],cancelled:[]}
        if(!allowed[old.status].includes(status)) throw new HttpError(409,'INVALID_TRANSITION','Choose the next step for this fitting')
        const rules=(await currentSettings(tx,config)).policies.fitting
        const start=status==='confirmed' && slot?new Date(slot):old.slot
        let end=old.slotEnd
        if(status==='confirmed') {
          if(!start || !Number.isFinite(start.getTime())) throw new HttpError(400,'SLOT_REQUIRED','Choose a fitting appointment')
          const local=new Date(start.getTime()+330*60000), minute=local.getUTCHours()*60+local.getUTCMinutes()
          if(start.getTime()<=Date.now() || !rules.days.includes(local.getUTCDay()) || minute<rules.startHour*60 ||
            minute+rules.slotMinutes>rules.endHour*60 || (minute-rules.startHour*60)%rules.slotMinutes!==0 || local.getUTCSeconds() || local.getUTCMilliseconds()) {
            throw new HttpError(409,'OUTSIDE_FITTING_HOURS','Select a future slot inside the configured India-time fitting hours')
          }
          end=new Date(start.getTime()+rules.slotMinutes*60000)
        }
        if(expectedDate && (start ? expectedDate<dayInIndia(start) : expectedDate<dayInIndia(new Date()))) throw new HttpError(400,'INVALID_COMPLETION','Expected completion must follow the fitting date')
        const [row]=await tx.update(fittings).set({status,slot:start,slotEnd:end,expectedDate,revision:revision+1}).where(and(eq(fittings.id,old.id),eq(fittings.revision,revision))).returning()
        await tx.insert(operationsAudit).values({actorId:actor.id,action:`fitting.${status}`,subject:row.id,note})
        return serialize(row)
      })
    } catch(error) {if(dbCause(error)==='23P01') throw new HttpError(409,'SLOT_TAKEN','This fitting slot overlaps an existing appointment');throw error}
  })
}
