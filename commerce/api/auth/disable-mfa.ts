import { eq } from 'drizzle-orm'
import type { Database } from '../db/index.js'
import { operationsAudit } from '../operations/schema.js'
import { staffChallenges, staffFactors, staffSessions, staffUsers } from './schema.js'

export async function disableStaffMfa(db: Database, email: string) {
  return db.transaction(async tx => {
    const [staff] = await tx.select({ id: staffUsers.id }).from(staffUsers)
      .where(eq(staffUsers.email, email)).for('update')
    if (!staff) throw new Error('Staff account not found')

    const [factor] = await tx.delete(staffFactors).where(eq(staffFactors.staffId, staff.id)).returning({ id: staffFactors.staffId })
    if (!factor) return false

    await tx.delete(staffSessions).where(eq(staffSessions.staffId, staff.id))
    await tx.delete(staffChallenges).where(eq(staffChallenges.staffId, staff.id))
    await tx.insert(operationsAudit).values({
      actorId: staff.id, action: 'staff.mfa.disabled', subject: staff.id,
      note: 'Enrollment removed and sessions revoked by trusted terminal operator',
    })
    return true
  })
}
