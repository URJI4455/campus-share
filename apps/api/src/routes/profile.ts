import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { query, transaction } from "../db.js";
import { requireAuth } from "../auth.js";
import {
  normalizeUsername,
  identityDigest,
  encryptSecret,
  opaqueToken,
} from "../security.js";
import { audit } from "../audit.js";

export function registerProfileRoutes(app: FastifyInstance) {
  app.patch(
    "/api/v1/me/profile",
    { preHandler: requireAuth() },
    async (req, reply) => {
      const b = req.body as any;
      const bio = String(b.bio ?? "").trim();
      if (bio.length > 100)
        return reply.code(400).send({
          error: {
            code: "BIO_TOO_LONG",
            message: "Bio must be 100 characters or fewer.",
          },
        });
      if (b.username !== undefined) {
        const username = normalizeUsername(String(b.username));
        if (!/^[a-z0-9_]{3,20}$/.test(username))
          return reply.code(400).send({
            error: {
              code: "INVALID_USERNAME",
              message:
                "Username must be 3–20 letters, numbers, or underscores.",
            },
          });
        const current = await query<any>(
          "SELECT username_canonical,username_changed_at FROM users WHERE id=$1",
          [req.actor!.id],
        );
        if (username !== current.rows[0].username_canonical) {
          const changed = current.rows[0].username_changed_at;
          const cooldownSetting = await query<any>(
            `SELECT setting_value #>> '{}' AS days FROM platform_settings WHERE setting_key='username_cooldown_days'`,
          );
          const cooldownDays = Math.min(
            Math.max(Number(cooldownSetting.rows[0]?.days ?? 30), 0),
            365,
          );
          if (
            changed &&
            new Date(changed).getTime() > Date.now() - cooldownDays * 86400000
          )
            return reply.code(429).send({
              error: {
                code: "USERNAME_COOLDOWN",
                message: `You can change your username once every ${cooldownDays} days.`,
              },
            });
          const conflict = await query<any>(
            "SELECT 1 FROM users WHERE username_canonical=$1 UNION SELECT 1 FROM reserved_usernames WHERE username_canonical=$1 AND (released_at IS NULL OR released_at>now())",
            [username],
          );
          if (conflict.rowCount)
            return reply.code(409).send({
              error: {
                code: "USERNAME_UNAVAILABLE",
                message: "That username is not available.",
              },
            });
          await query(
            "INSERT INTO reserved_usernames(username_canonical,reason,released_at) VALUES($1,'previous_username',now()+($2::text||' days')::interval) ON CONFLICT(username_canonical) DO UPDATE SET released_at=EXCLUDED.released_at",
            [current.rows[0].username_canonical, cooldownDays],
          );
          await query(
            "UPDATE users SET username_canonical=$1,username_display=$2,username_changed_at=now(),updated_at=now() WHERE id=$3",
            [username, String(b.username).trim(), req.actor!.id],
          );
        }
      }
      if (b.avatarMediaId !== undefined) {
        const next = String(b.avatarMediaId ?? "").trim() || null;
        if (next) {
          const media = await query<any>(
            `SELECT id FROM media_assets WHERE id=$1 AND owner_user_id=$2 AND context='profile_avatar' AND tier='tier2_student' AND status='staged'`,
            [next, req.actor!.id],
          );
          if (!media.rowCount)
            return reply.code(400).send({
              error: {
                code: "INVALID_AVATAR",
                message: "Upload a valid profile image first.",
              },
            });
        }
        const old = await query<any>(
          "SELECT avatar_media_id FROM student_profiles WHERE user_id=$1",
          [req.actor!.id],
        );
        await query(
          "UPDATE student_profiles SET avatar_media_id=$1 WHERE user_id=$2",
          [next, req.actor!.id],
        );
        if (next)
          await query(
            "UPDATE media_assets SET status='attached',parent_type='student_profile',parent_id=$1 WHERE id=$2",
            [req.actor!.id, next],
          );
        if (
          old.rows[0]?.avatar_media_id &&
          old.rows[0].avatar_media_id !== next
        )
          await query(
            "UPDATE media_assets SET status='hidden',purge_after_at=now()+interval '30 days' WHERE id=$1",
            [old.rows[0].avatar_media_id],
          );
      }
      await query(
        "UPDATE student_profiles SET bio=$1,updated_at=now() WHERE user_id=$2",
        [bio, req.actor!.id],
      );
      return { message: "Profile updated." };
    },
  );
  app.get(
    "/api/v1/profiles/:username",
    { preHandler: requireAuth({ verified: true }) },
    async (req, reply) => {
      const { username } = req.params as any;
      const { rows } = await query<any>(
        `SELECT u.id,u.username_display,p.bio,p.avatar_media_id,p.verification_status,p.batch,un.name AS university,
      au.name AS academic_unit,ca.name AS campus FROM users u JOIN student_profiles p ON p.user_id=u.id
      LEFT JOIN universities un ON un.id=p.university_id LEFT JOIN academic_units au ON au.id=p.academic_unit_id
      LEFT JOIN campuses ca ON ca.id=p.campus_id WHERE u.username_canonical=$1 AND u.status='active' AND p.verification_status='verified'`,
        [normalizeUsername(username)],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Profile not found." },
        });
      const restricted = await query(
        "SELECT 1 FROM account_restrictions WHERE user_id=$1 AND restriction_code='hide_public_profile' AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at>now())",
        [rows[0].id],
      );
      if (restricted.rowCount)
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Profile not found." },
        });
      return { profile: rows[0] };
    },
  );
  app.delete(
    "/api/v1/me/account",
    { preHandler: requireAuth() },
    async (req, reply) => {
      const { password, confirm } = req.body as any;
      if (confirm !== "DELETE")
        return reply.code(400).send({
          error: {
            code: "CONFIRMATION_REQUIRED",
            message: "Type DELETE to confirm permanent account deletion.",
          },
        });
      const { rows } = await query<any>(
        "SELECT password_hash,email,username_canonical FROM users WHERE id=$1",
        [req.actor!.id],
      );
      if (
        !rows[0] ||
        !(await bcrypt.compare(String(password ?? ""), rows[0].password_hash))
      )
        return reply.code(401).send({
          error: {
            code: "PASSWORD_INVALID",
            message: "Enter your current password to confirm deletion.",
          },
        });
      const verification = await query<any>(
        `SELECT university_id,student_id_normalized FROM student_verifications WHERE user_id=$1 AND student_id_normalized<>'' ORDER BY created_at DESC LIMIT 1`,
        [req.actor!.id],
      );
      const profile = await query<any>(
        "SELECT verification_restriction_on FROM student_profiles WHERE user_id=$1",
        [req.actor!.id],
      );
      const activeRestrictions = await query<any>(
        `SELECT id,scope,reason_code,created_by,created_at,expires_at FROM account_restrictions WHERE user_id=$1 AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at>now())`,
        [req.actor!.id],
      );
      const digest = verification.rows[0]
        ? identityDigest(
            verification.rows[0].university_id,
            verification.rows[0].student_id_normalized,
          )
        : null;
      const deleted = await transaction(async (c) => {
        let hmacId: string | null = null;
        if (digest) {
          const keyVersion = Number(process.env.IDENTITY_HMAC_KEY_VERSION ?? 1);
          const { rows } = await c.query<any>(
            `INSERT INTO identity_prevention_hmacs(university_id,key_version,hmac_digest,has_active_hold,clean_cooldown_until)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT(university_id,key_version,hmac_digest) DO UPDATE SET has_active_hold=EXCLUDED.has_active_hold,clean_cooldown_until=EXCLUDED.clean_cooldown_until RETURNING id`,
            [
              verification.rows[0].university_id,
              keyVersion,
              digest,
              Boolean(
                profile.rows[0]?.verification_restriction_on ||
                activeRestrictions.rowCount,
              ),
              profile.rows[0]?.verification_restriction_on ||
              activeRestrictions.rowCount
                ? null
                : new Date(Date.now() + 30 * 86400000),
            ],
          );
          hmacId = rows[0].id;
          for (const restriction of activeRestrictions.rows) {
            await c.query(
              `INSERT INTO identity_protection_holds(hmac_id,hold_type,reason_code,ref_id,created_by,created_at,next_review_at)
            VALUES($1,'enforcement_hold',$2,$3,$4,$5,CASE WHEN $6 IS NULL THEN now()+interval '24 months' ELSE $6 END)
            ON CONFLICT DO NOTHING`,
              [
                hmacId,
                restriction.reason_code,
                restriction.id,
                restriction.created_by,
                restriction.created_at,
                restriction.expires_at ?? null,
              ],
            );
          }
          if (profile.rows[0]?.verification_restriction_on) {
            const decision = await c.query<any>(
              `SELECT actor_user_id,created_at,reason_code FROM admin_audit_log WHERE target_type='user' AND target_id=$1 AND action='verification_restriction.enabled' ORDER BY created_at DESC LIMIT 1`,
              [req.actor!.id],
            );
            const founder =
              decision.rows[0]?.actor_user_id ??
              (
                await c.query<any>(
                  `SELECT a.user_id FROM admin_role_assignments a JOIN admin_roles r ON r.id=a.role_id WHERE r.name='Founder' AND a.revoked_at IS NULL LIMIT 1`,
                )
              ).rows[0]?.user_id;
            if (founder)
              await c.query(
                `INSERT INTO identity_protection_holds(hmac_id,hold_type,reason_code,created_by,created_at,next_review_at)
            VALUES($1,'verification_restriction',$2,$3,COALESCE($4,now()),now()+interval '24 months') ON CONFLICT DO NOTHING`,
                [
                  hmacId,
                  decision.rows[0]?.reason_code ?? "verification_restricted",
                  founder,
                  decision.rows[0]?.created_at ?? null,
                ],
              );
          }
        }
        const mail = await c.query<any>(
          "INSERT INTO deletion_mail_queue(user_id,recipient_encrypted,expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING id",
          [req.actor!.id, encryptSecret(rows[0].email)],
        );
        await c.query(
          `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('account.deletion_authorized',$1,$2::jsonb)`,
          [
            `account-deleted:${req.actor!.id}`,
            JSON.stringify({
              userId: req.actor!.id,
              deletionMailId: mail.rows[0].id,
              hmacId,
            }),
          ],
        );
        await c.query(
          "UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
          [req.actor!.id],
        );
        await c.query(
          "UPDATE marketplace_listings SET status='user_deleted',contact_phone_private=NULL,contact_telegram_private=NULL WHERE owner_user_id=$1 AND status IN ('active','unavailable','hidden_by_enforcement')",
          [req.actor!.id],
        );
        await c.query(
          "UPDATE lost_found_reports SET status='user_deleted',contact_phone_private=NULL,contact_telegram_private=NULL WHERE owner_user_id=$1 AND status IN ('active','hidden_by_enforcement')",
          [req.actor!.id],
        );
        await c.query(
          "UPDATE media_assets SET status='hidden',purge_after_at=CASE WHEN hold_purge THEN purge_after_at ELSE now() END WHERE owner_user_id=$1 AND tier='tier2_student' AND status<>'purged'",
          [req.actor!.id],
        );
        await c.query(
          "UPDATE media_assets SET status='hidden',purge_after_at=CASE WHEN hold_purge THEN purge_after_at ELSE now()+interval '30 days' END WHERE owner_user_id=$1 AND tier='tier1_evidence' AND status<>'purged'",
          [req.actor!.id],
        );
        await c.query(
          "UPDATE student_verifications SET full_name_private='[deleted]',student_id_normalized='',phone_e164_private='',reviewer_id=NULL WHERE user_id=$1",
          [req.actor!.id],
        );
        await c.query("DELETE FROM student_identity_claims WHERE user_id=$1", [
          req.actor!.id,
        ]);
        await c.query("DELETE FROM notifications WHERE user_id=$1", [
          req.actor!.id,
        ]);
        await c.query("DELETE FROM notification_preferences WHERE user_id=$1", [
          req.actor!.id,
        ]);
        await c.query(
          "UPDATE secret_handoffs SET consumed_at=now(),encrypted_secret='' WHERE user_id=$1",
          [req.actor!.id],
        );
        await c.query(
          "UPDATE auth_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL",
          [req.actor!.id],
        );
        const tombstone = `deleted+${req.actor!.id}@campus-share.invalid`;
        const uname = `deleted_${req.actor!.id.replaceAll("-", "").slice(0, 16)}`;
        await c.query(
          "UPDATE users SET email=$1,email_canonical=$1,username_canonical=$2,username_display=$2,password_hash=$3,status='deleted',deleted_at=now(),updated_at=now() WHERE id=$4",
          [
            tombstone,
            uname,
            await bcrypt.hash(opaqueToken(), 12),
            req.actor!.id,
          ],
        );
        if (hmacId)
          await c.query(
            "UPDATE identity_prevention_hmacs SET has_active_hold=EXISTS(SELECT 1 FROM identity_protection_holds WHERE hmac_id=$1 AND cleared_at IS NULL),clean_cooldown_until=CASE WHEN EXISTS(SELECT 1 FROM identity_protection_holds WHERE hmac_id=$1 AND cleared_at IS NULL) THEN NULL ELSE now()+interval '30 days' END WHERE id=$1",
            [hmacId],
          );
        if (rows[0].username_canonical)
          await c.query(
            "INSERT INTO reserved_usernames(username_canonical,reason,released_at) VALUES($1,'previous_username',now()+interval '30 days') ON CONFLICT(username_canonical) DO UPDATE SET released_at=EXCLUDED.released_at",
            [rows[0].username_canonical],
          );
        return mail.rows[0].id;
      });
      await audit(
        req.actor!.id,
        "account.deleted",
        "user",
        req.actor!.id,
        "account",
      );
      reply.clearCookie("cs_session", { path: "/" });
      return {
        message: "Account deleted. A final confirmation email will be sent.",
        deletionMailId: deleted,
      };
    },
  );
}
