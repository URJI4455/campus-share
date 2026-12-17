import { query } from "./db.js";

export async function audit(
  actorId: string | null,
  action: string,
  targetType?: string,
  targetId?: string,
  service?: string,
  reasonCode?: string,
  beforeAfter?: unknown,
) {
  await query(
    `INSERT INTO admin_audit_log(actor_user_id,action,target_type,target_id,service,reason_code,before_after)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [
      actorId,
      action,
      targetType ?? null,
      targetId ?? null,
      service ?? null,
      reasonCode ?? null,
      beforeAfter ? JSON.stringify(beforeAfter) : null,
    ],
  );
}
