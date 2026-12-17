import { transaction, query } from "./db.js";
import { sendEmail } from "./email.js";
import { decryptSecret } from "./security.js";
import { deleteObject } from "./storage.js";

function appUrl(path: string) {
  return `${process.env.WEB_ORIGIN ?? "http://localhost:5173"}${path}`;
}

async function notice(
  sourceEventId: string,
  userId: string,
  title: string,
  body: string,
  category: "A" | "B",
  template: string,
  action?: string,
) {
  const { rows } = await query<any>(
    `INSERT INTO notifications(user_id,source_event_id,template_id,category,title,body,action_url,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '90 days') ON CONFLICT(user_id,source_event_id) DO NOTHING RETURNING id`,
    [userId, sourceEventId, template, category, title, body, action ?? null],
  );
  if (!rows[0]) return;
  await query(
    `INSERT INTO notification_deliveries(notification_id,user_id,channel,status,anonymize_after)
    VALUES($1,$2,'in_app','sent',now()+interval '30 days')`,
    [rows[0].id, userId],
  );
  const pref = await query<any>(
    "SELECT email_lf_matches,email_expirations FROM notification_preferences WHERE user_id=$1",
    [userId],
  );
  const user = await query<any>("SELECT email,status FROM users WHERE id=$1", [
    userId,
  ]);
  const emailAllowed =
    category === "A" ||
    (template.startsWith("lf.match")
      ? pref.rows[0]?.email_lf_matches
      : template.startsWith("content.expir")
        ? pref.rows[0]?.email_expirations
        : false);
  if (
    user.rows[0]?.email &&
    user.rows[0]?.status === "active" &&
    emailAllowed
  ) {
    await query(
      `INSERT INTO notification_deliveries(notification_id,user_id,channel,recipient_ref,status,attempt_count,next_retry_at,anonymize_after)
      VALUES($1,$2,'email',$3,'pending',0,now(),now()+interval '30 days')`,
      [rows[0].id, userId, user.rows[0].email],
    );
  }
}

async function processEvent(id: string, type: string, payload: any) {
  if (
    type === "auth.email_verification_requested" ||
    type === "auth.password_reset_requested"
  ) {
    const handoff = await query<any>(
      `SELECT id,encrypted_secret,user_id FROM secret_handoffs WHERE id=$1 AND consumed_at IS NULL AND expires_at>now()`,
      [payload.handoffId],
    );
    if (!handoff.rows[0]) throw new Error("Secret handoff missing or expired");
    const secret = decryptSecret(handoff.rows[0].encrypted_secret);
    const user = await query<any>("SELECT email FROM users WHERE id=$1", [
      handoff.rows[0].user_id,
    ]);
    const verify = type === "auth.email_verification_requested";
    const link = appUrl(
      `/?${verify ? "verify" : "reset"}=${encodeURIComponent(secret)}`,
    );
    await sendEmail(
      user.rows[0].email,
      verify
        ? "Verify your Campus Share email"
        : "Reset your Campus Share password",
      `<p>${verify ? "Confirm your email" : "Choose a new password"} to continue.</p><p><a href="${link}">${verify ? "Verify email" : "Reset password"}</a></p>`,
    );
    await query(
      "UPDATE secret_handoffs SET consumed_at=now(),encrypted_secret='' WHERE id=$1",
      [payload.handoffId],
    );
    return;
  }
  if (type === "verification.submitted") {
    const admins = await query<any>(
      `SELECT DISTINCT a.user_id FROM admin_role_assignments a JOIN admin_roles r ON r.id=a.role_id WHERE r.name='Founder' AND a.revoked_at IS NULL`,
    );
    for (const a of admins.rows)
      await notice(
        id,
        a.user_id,
        "Student verification needs review",
        "A student submitted a verification application.",
        "A",
        "verification.submitted",
        appUrl("/?page=admin"),
      );
  } else if (type === "verification.decision_made") {
    const title =
      payload.decision === "verified"
        ? "Student verification approved"
        : payload.decision === "rejected"
          ? "Student verification needs correction"
          : "Additional information requested";
    const body =
      payload.decision === "verified"
        ? "Your student verification is approved. Student services are available."
        : payload.decision === "rejected"
          ? "Your verification was not approved. Review the reason and resubmit if eligible."
          : "The Founder requested additional information for your application.";
    await notice(
      id,
      payload.userId,
      title,
      body,
      "A",
      "verification.decision",
      appUrl("/?page=account"),
    );
  } else if (type === "marketplace.listing_published") {
    await query(
      `INSERT INTO analytics_events(event_id,event_name,occurred_at,source_service,actor_ref,target_ref,event_properties)
      VALUES(gen_random_uuid(),'listing_published',now(),'marketplace',$1,$2,'{}'::jsonb) ON CONFLICT DO NOTHING`,
      [payload.actorRef, payload.listingId],
    );
  } else if (type === "lost_found.report_published") {
    await query(
      `INSERT INTO analytics_events(event_id,event_name,occurred_at,source_service,actor_ref,target_ref,event_properties)
      VALUES(gen_random_uuid(),'report_published',now(),'lost_found',$1,$2,'{}'::jsonb) ON CONFLICT DO NOTHING`,
      [payload.actorRef, payload.reportId],
    );
  } else if (type === "lost_found.match_suggested") {
    const owners = await query<any>(
      `SELECT DISTINCT owner_user_id FROM lost_found_reports WHERE id=ANY($1::uuid[]) AND status='active'`,
      [[payload.lostReportId, payload.foundReportId]],
    );
    for (const r of owners.rows)
      await notice(
        id,
        r.owner_user_id,
        "Possible Lost & Found match",
        "Suggested possible match only—does not prove ownership. Contact the other student to verify privately.",
        "B",
        "lf.match",
        appUrl("/?page=lost-found"),
      );
    await query(
      `INSERT INTO analytics_events(event_id,event_name,occurred_at,source_service,target_ref,event_properties)
      VALUES(gen_random_uuid(),'match_suggested',now(),'lost_found',$1,$2::jsonb)`,
      [
        payload.lostReportId,
        JSON.stringify({ foundReportId: payload.foundReportId }),
      ],
    );
  } else if (type === "appeal.submitted") {
    const admins = await query<any>(
      `SELECT DISTINCT a.user_id FROM admin_role_assignments a JOIN admin_roles r ON r.id=a.role_id WHERE r.name='Founder' AND a.revoked_at IS NULL`,
    );
    for (const a of admins.rows)
      await notice(
        id,
        a.user_id,
        "Appeal needs review",
        "A student submitted an appeal.",
        "A",
        "appeal.submitted",
        appUrl("/?page=admin"),
      );
  } else if (type === "appeal.decided") {
    await notice(
      id,
      payload.userId,
      "Appeal decision recorded",
      `Your appeal has been ${payload.decision}.`,
      "A",
      "appeal.decided",
      appUrl("/?page=account"),
    );
  } else if (type === "enforcement.restriction_changed") {
    const u = await query<any>(
      "SELECT user_id,scope,restriction_code FROM account_restrictions WHERE id=$1",
      [payload.restrictionId],
    );
    if (u.rows[0])
      await notice(
        id,
        u.rows[0].user_id,
        "Account restriction applied",
        `A ${u.rows[0].scope} restriction is active. Submit an appeal from your account if you believe this is an error.`,
        "A",
        "enforcement.applied",
        appUrl("/?page=account"),
      );
  } else if (type.startsWith("moderation.content_removed")) {
    if (payload.userId)
      await notice(
        id,
        payload.userId,
        "Content removed",
        "A Campus Share moderator removed content after review. You may submit one appeal within 14 days.",
        "B",
        "content.removed",
        appUrl("/?page=account"),
      );
  } else if (type === "account.deletion_authorized") {
    const { rows } = await query<any>(
      "SELECT id,user_id,recipient_encrypted FROM deletion_mail_queue WHERE id=$1 AND expires_at>now()",
      [payload.deletionMailId],
    );
    if (rows[0]) {
      const recipient = decryptSecret(rows[0].recipient_encrypted);
      await sendEmail(
        recipient,
        "Campus Share account deleted",
        "<p>Your Campus Share account has been deleted. This account cannot be reactivated.</p><p>Student identity reuse is subject to the published cooldown and any active identity-protection hold.</p>",
      );
      await query("DELETE FROM deletion_mail_queue WHERE id=$1", [rows[0].id]);
    }
  }
}

export async function processOutboxBatch(limit = 20) {
  const events = await transaction(async (c) => {
    const { rows } = await c.query<any>(
      `SELECT id,event_type,payload_json,attempt_count FROM outbox_events
      WHERE status='pending' AND (next_retry_at IS NULL OR next_retry_at<=now()) ORDER BY created_at
      FOR UPDATE SKIP LOCKED LIMIT $1`,
      [limit],
    );
    if (rows.length)
      await c.query(
        "UPDATE outbox_events SET status='processing',claimed_at=now(),attempt_count=attempt_count+1 WHERE id=ANY($1::uuid[])",
        [rows.map((r: any) => r.id)],
      );
    return rows;
  });
  for (const event of events) {
    try {
      await processEvent(event.id, event.event_type, event.payload_json);
      await query(
        "UPDATE outbox_events SET status='processed',processed_at=now(),claimed_at=NULL WHERE id=$1",
        [event.id],
      );
    } catch (error) {
      const attempts = Number(event.attempt_count) + 1;
      const status = attempts >= 5 ? "dead_letter" : "pending";
      const wait = Math.min(2 ** attempts, 60);
      await query(
        "UPDATE outbox_events SET status=$1,claimed_at=NULL,next_retry_at=now()+($2::text||' minutes')::interval WHERE id=$3",
        [status, wait, event.id],
      );
      console.error("outbox event failed", {
        id: event.id,
        type: event.event_type,
        attempts,
        error: error instanceof Error ? error.message : "unknown",
      });
    }
  }
}

export async function processDeliveryBatch(limit = 20) {
  const due = await transaction(async (c) => {
    const { rows } = await c.query<any>(
      `SELECT d.id,d.notification_id,d.user_id,d.recipient_ref,d.attempt_count,n.title,n.body,n.category
      FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id
      WHERE d.channel='email' AND d.status IN ('pending','retry') AND d.attempt_count<5 AND (d.next_retry_at IS NULL OR d.next_retry_at<=now())
      ORDER BY d.created_at FOR UPDATE OF d SKIP LOCKED LIMIT $1`,
      [limit],
    );
    if (rows.length)
      await c.query(
        "UPDATE notification_deliveries SET status='sending',attempt_count=attempt_count+1 WHERE id=ANY($1::uuid[])",
        [rows.map((x: any) => x.id)],
      );
    return rows;
  });
  for (const d of due) {
    try {
      await sendEmail(
        d.recipient_ref,
        d.title,
        `<h2>${escapeHtml(d.title)}</h2><p>${escapeHtml(d.body)}</p>`,
      );
      await query(
        "UPDATE notification_deliveries SET status='sent',recipient_ref=NULL WHERE id=$1",
        [d.id],
      );
    } catch (error) {
      const attempts = Number(d.attempt_count) + 1;
      const status = attempts >= 5 ? "failed" : "retry";
      const delay = Math.min(2 ** attempts, 60);
      await query(
        "UPDATE notification_deliveries SET status=$1,next_retry_at=now()+($2::text||' minutes')::interval WHERE id=$3",
        [status, delay, d.id],
      );
      console.error("email delivery failed", {
        id: d.id,
        attempts,
        error: error instanceof Error ? error.message : "unknown",
      });
    }
  }
}
function escapeHtml(s: string) {
  return s.replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ] ?? ch,
  );
}

export async function runScheduledTasks() {
  await query(
    "DELETE FROM auth_login_failures WHERE failed_at<now()-interval '30 days'",
  );
  await query(`UPDATE identity_protection_holds SET review_status='due'
    WHERE cleared_at IS NULL AND review_status='not_due' AND next_review_at<=now()`);
  await query(
    "UPDATE outbox_events SET status='pending',claimed_at=NULL WHERE status='processing' AND claimed_at<now()-interval '10 minutes'",
  );
  await query(
    "UPDATE users SET email='expired+'||replace(id::text,'-','')||'@campus-share.invalid',email_canonical='expired+'||replace(id::text,'-','')||'@campus-share.invalid',username_canonical='expired_'||replace(id::text,'-',''),username_display='expired_'||replace(id::text,'-',''),password_hash='!',status='deleted',deleted_at=now(),updated_at=now() WHERE status='pending_email' AND created_at<now()-interval '7 days'",
  );
  await query(
    "UPDATE marketplace_listings SET status='expired',contact_phone_private=NULL,contact_telegram_private=NULL,updated_at=now() WHERE status IN ('active','unavailable','hidden_by_enforcement') AND expires_at<=now()",
  );
  await query(
    "UPDATE lost_found_reports SET status='expired',contact_phone_private=NULL,contact_telegram_private=NULL,updated_at=now() WHERE status IN ('active','hidden_by_enforcement') AND expires_at<=now()",
  );
  await query(`UPDATE media_assets m SET status='hidden',purge_after_at=COALESCE(m.purge_after_at,now()+interval '30 days')
    WHERE m.tier='tier2_student' AND m.status='attached' AND (
      (m.parent_type='marketplace_listing' AND NOT EXISTS(SELECT 1 FROM marketplace_listings l WHERE l.id=m.parent_id AND l.status IN ('active','unavailable')))
      OR (m.parent_type='lost_found_report' AND NOT EXISTS(SELECT 1 FROM lost_found_reports r WHERE r.id=m.parent_id AND r.status='active')))`);
  await query(`UPDATE media_assets m SET status='hidden',purge_after_at=COALESCE(m.purge_after_at,v.reviewed_at+interval '30 days')
    FROM student_verifications v WHERE m.tier='tier1_evidence' AND m.parent_type='student_verification' AND m.parent_id=v.id
      AND v.reviewed_at IS NOT NULL AND v.status IN ('verified','rejected','info_requested','superseded') AND m.status='attached'`);
  await query(`UPDATE media_assets m SET purge_after_at=NULL FROM appeals a
    WHERE m.status='hidden' AND m.parent_id=a.target_id AND a.target_type='content_removal' AND a.status='pending'`);
  await query(`UPDATE media_assets m SET purge_after_at=now()+interval '30 days' FROM appeals a
    WHERE m.status='hidden' AND m.parent_id=a.target_id AND a.target_type='content_removal' AND a.status='upheld' AND m.purge_after_at IS NULL`);
  await query(`UPDATE marketplace_listings SET status='permanently_purged',title='[purged]',description=lpad('[content purged]',300,' '),contact_phone_private=NULL,contact_telegram_private=NULL,price_etb=0,updated_at=now()
    WHERE status IN ('expired','user_deleted','removed_by_moderation') AND updated_at<now()-interval '30 days'
      AND NOT EXISTS(SELECT 1 FROM appeals a WHERE a.target_id=marketplace_listings.id AND a.target_type='content_removal' AND a.status='pending')`);
  await query(`UPDATE lost_found_reports SET status='permanently_purged',item_name='[purged]',description=lpad('[content purged]',300,' '),location_text='',contact_phone_private=NULL,contact_telegram_private=NULL,updated_at=now()
    WHERE status IN ('expired','user_deleted','removed_by_moderation') AND updated_at<now()-interval '30 days'
      AND NOT EXISTS(SELECT 1 FROM appeals a WHERE a.target_id=lost_found_reports.id AND a.target_type='content_removal' AND a.status='pending')`);
  await query(`DELETE FROM analytics_events WHERE delete_after<=now()`);
  await query(`DELETE FROM notifications WHERE expires_at<=now()`);
  await query(
    `UPDATE notification_deliveries SET recipient_ref=NULL WHERE anonymize_after<=now() AND recipient_ref IS NOT NULL`,
  );
  await query(
    `DELETE FROM reserved_usernames WHERE released_at IS NOT NULL AND released_at<=now()`,
  );
  await query(`UPDATE identity_prevention_hmacs SET hmac_digest=encode(gen_random_bytes(32),'hex'),clean_cooldown_until=NULL
    WHERE has_active_hold=false AND clean_cooldown_until IS NOT NULL AND clean_cooldown_until<=now()`);
  const { rows } =
    await query<any>(`SELECT id,storage_key FROM media_assets WHERE status IN ('hidden','staged') AND hold_purge=false
    AND ((purge_after_at IS NOT NULL AND purge_after_at<=now()) OR (status='staged' AND staged_expires_at<=now())) ORDER BY created_at LIMIT 100`);
  for (const media of rows) {
    await deleteObject(media.storage_key);
    await query(
      "UPDATE media_assets SET status='purged',purge_after_at=NULL WHERE id=$1",
      [media.id],
    );
    await query(
      "INSERT INTO media_access_audit(media_id,action) VALUES($1,'purge')",
      [media.id],
    );
  }
}

export function startWorker() {
  let busy = false;
  let lastScheduled = 0;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await processOutboxBatch();
      await processDeliveryBatch();
      await query(
        "DELETE FROM secret_handoffs WHERE expires_at<now() OR consumed_at<now()-interval '1 hour'",
      );
      await query("DELETE FROM deletion_mail_queue WHERE expires_at<now()");
      await query(
        "DELETE FROM auth_tokens WHERE expires_at<now() OR used_at<now()-interval '30 days'",
      );
      if (Date.now() - lastScheduled >= 60000) {
        await runScheduledTasks();
        lastScheduled = Date.now();
      }
    } catch (e) {
      console.error("worker cycle failed", e);
    } finally {
      busy = false;
    }
  }, 1000).unref();
}
