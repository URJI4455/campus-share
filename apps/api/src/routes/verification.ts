import type { FastifyInstance } from "fastify";
import { query, transaction } from "../db.js";
import { requireAuth, requireFounder } from "../auth.js";
import { identityDigest, normalizeStudentId } from "../security.js";
import { audit } from "../audit.js";

const MEDIA_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function registerVerificationRoutes(app: FastifyInstance) {
  app.post(
    "/api/v1/me/verification",
    { preHandler: requireAuth() },
    async (req, reply) => {
      const b = req.body as any;
      const required = [
        "universityId",
        "campusId",
        "academicUnitId",
        "fullName",
        "studentId",
        "batch",
        "phone",
        "idFrontMediaId",
        "idBackMediaId",
      ];
      const missing = required.filter((k) => !String(b?.[k] ?? "").trim());
      if (missing.length)
        return reply.code(400).send({
          error: {
            code: "FIELDS_REQUIRED",
            message: "Complete every student verification field.",
            fields: missing,
          },
        });
      if (
        ![
          "1st Year",
          "2nd Year",
          "3rd Year",
          "4th Year",
          "5th Year",
          "6th Year",
          "GC",
        ].includes(b.batch)
      )
        return reply.code(400).send({
          error: {
            code: "INVALID_BATCH",
            message: "Select a valid year of study.",
          },
        });
      if (!/^\+251[0-9]{9}$/.test(b.phone))
        return reply.code(400).send({
          error: {
            code: "INVALID_PHONE",
            message: "Use an Ethiopian phone number in +251 format.",
          },
        });
      if (
        !MEDIA_UUID.test(b.idFrontMediaId) ||
        !MEDIA_UUID.test(b.idBackMediaId)
      )
        return reply.code(400).send({
          error: {
            code: "ID_IMAGES_REQUIRED",
            message: "Upload both sides of your university ID card.",
          },
        });
      const profile = await query<any>(
        "SELECT verification_restriction_on FROM student_profiles WHERE user_id=$1",
        [req.actor!.id],
      );
      if (profile.rows[0]?.verification_restriction_on)
        return reply.code(403).send({
          error: {
            code: "VERIFICATION_RESTRICTED",
            message: "You cannot submit another verification application.",
          },
        });
      const catalog = await query<any>(
        `SELECT u.id FROM academic_units u JOIN campuses c ON c.id=u.campus_id
      WHERE u.id=$1 AND u.campus_id=$2 AND u.university_id=$3 AND u.is_active AND u.catalogue_status='confirmed'
        AND c.is_active`,
        [b.academicUnitId, b.campusId, b.universityId],
      );
      if (!catalog.rowCount)
        return reply.code(400).send({
          error: {
            code: "INVALID_ACADEMIC_UNIT",
            message: "Choose an active academic unit for the selected campus.",
          },
        });
      const media = await query<any>(
        `SELECT id,tier,status,owner_user_id,context FROM media_assets WHERE id=ANY($1::uuid[])`,
        [[b.idFrontMediaId, b.idBackMediaId]],
      );
      if (
        media.rowCount !== 2 ||
        media.rows.some(
          (m: any) =>
            m.tier !== "tier1_evidence" ||
            m.status !== "staged" ||
            m.owner_user_id !== req.actor!.id,
        )
      )
        return reply.code(400).send({
          error: {
            code: "INVALID_EVIDENCE",
            message: "Both private ID images must be uploaded to this account.",
          },
        });
      const normalized = normalizeStudentId(String(b.studentId));
      const digest = identityDigest(b.universityId, normalized);
      const existing = await query<any>(
        `SELECT h.id FROM identity_prevention_hmacs h WHERE h.university_id=$1 AND h.key_version=$2 AND h.hmac_digest=$3
      AND (h.has_active_hold OR h.clean_cooldown_until>now())`,
        [
          b.universityId,
          Number(process.env.IDENTITY_HMAC_KEY_VERSION ?? 1),
          digest,
        ],
      );
      if (existing.rowCount)
        return reply.code(409).send({
          error: {
            code: "IDENTITY_REVIEW_REQUIRED",
            message:
              "This student identity is already associated with an account. Contact Campus Share support if you believe this is an error.",
          },
        });
      const prior = await query<any>(
        `SELECT status,attempt_number FROM student_verifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`,
        [req.actor!.id],
      );
      if (prior.rows[0]?.status === "verified")
        return reply.code(409).send({
          error: {
            code: "ALREADY_VERIFIED",
            message: "This account is already verified.",
          },
        });
      if (["pending", "identity_conflict"].includes(prior.rows[0]?.status))
        return reply.code(409).send({
          error: {
            code: "APPLICATION_PENDING",
            message: "Your application is already awaiting review.",
          },
        });
      if (
        prior.rows[0]?.attempt_number >= 2 &&
        prior.rows[0]?.status === "rejected"
      )
        return reply.code(409).send({
          error: {
            code: "ATTEMPTS_EXHAUSTED",
            message: "Contact support to resolve your verification status.",
          },
        });
      let result: any;
      try {
        result = await transaction(async (c) => {
          await c.query(
            `UPDATE student_verifications SET status='superseded' WHERE user_id=$1 AND status='info_requested'`,
            [req.actor!.id],
          );
          const { rows } = await c.query<any>(
            `INSERT INTO student_verifications(user_id,university_id,campus_id,academic_unit_id,batch,full_name_private,
        student_id_normalized,phone_e164_private,id_front_media_id,id_back_media_id,attempt_number)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
            [
              req.actor!.id,
              b.universityId,
              b.campusId,
              b.academicUnitId,
              b.batch,
              String(b.fullName).trim(),
              normalized,
              b.phone,
              b.idFrontMediaId,
              b.idBackMediaId,
              prior.rows[0]?.status === "info_requested"
                ? prior.rows[0].attempt_number
                : (prior.rows[0]?.attempt_number ?? 0) + 1,
            ],
          );
          const claim = await c.query<any>(
            `INSERT INTO student_identity_claims(user_id,university_id,key_version,hmac_digest,verification_id,status)
        VALUES($1,$2,$3,$4,$5,'pending') ON CONFLICT(university_id,key_version,hmac_digest) DO UPDATE
        SET verification_id=EXCLUDED.verification_id,status='pending' WHERE student_identity_claims.user_id=EXCLUDED.user_id RETURNING id`,
            [
              req.actor!.id,
              b.universityId,
              Number(process.env.IDENTITY_HMAC_KEY_VERSION ?? 1),
              digest,
              rows[0].id,
            ],
          );
          if (!claim.rowCount) {
            throw Object.assign(
              new Error(
                "This student identity is already associated with another account.",
              ),
              { code: "IDENTITY_CONFLICT" },
            );
          }
          await c.query(
            "UPDATE student_profiles SET verification_status='pending',university_id=$1,campus_id=$2,academic_unit_id=$3,batch=$4,updated_at=now() WHERE user_id=$5",
            [
              b.universityId,
              b.campusId,
              b.academicUnitId,
              b.batch,
              req.actor!.id,
            ],
          );
          await c.query(
            "UPDATE media_assets SET status='attached',parent_type='student_verification',parent_id=$1 WHERE id=ANY($2::uuid[])",
            [rows[0].id, [b.idFrontMediaId, b.idBackMediaId]],
          );
          await c.query(
            `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('verification.submitted',$1,$2::jsonb)`,
            [
              `verification-submitted:${rows[0].id}`,
              JSON.stringify({ verificationId: rows[0].id }),
            ],
          );
          return rows[0];
        });
      } catch (error: any) {
        if (error.code === "IDENTITY_CONFLICT") {
          const existingClaim = await query<any>(
            `SELECT user_id FROM student_identity_claims WHERE university_id=$1 AND key_version=$2 AND hmac_digest=$3 AND user_id<>$4 LIMIT 1`,
            [
              b.universityId,
              Number(process.env.IDENTITY_HMAC_KEY_VERSION ?? 1),
              digest,
              req.actor!.id,
            ],
          );
          if (existingClaim.rows[0]?.user_id)
            await transaction(async (c) => {
              await c.query(
                `UPDATE student_verifications SET status='superseded' WHERE user_id=$1 AND status='info_requested'`,
                [req.actor!.id],
              );
              const application = await c.query<any>(
                `INSERT INTO student_verifications(user_id,university_id,campus_id,academic_unit_id,batch,full_name_private,
                  student_id_normalized,phone_e164_private,id_front_media_id,id_back_media_id,attempt_number,status)
                 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'identity_conflict') RETURNING id`,
                [
                  req.actor!.id,
                  b.universityId,
                  b.campusId,
                  b.academicUnitId,
                  b.batch,
                  String(b.fullName).trim(),
                  normalized,
                  b.phone,
                  b.idFrontMediaId,
                  b.idBackMediaId,
                  prior.rows[0]?.status === "info_requested"
                    ? prior.rows[0].attempt_number
                    : (prior.rows[0]?.attempt_number ?? 0) + 1,
                ],
              );
              await c.query(
                `INSERT INTO verification_identity_conflicts(candidate_user_id,existing_user_id,candidate_verification_id,university_id,key_version,identity_digest)
                 VALUES($1,$2,$3,$4,$5,$6)`,
                [
                  req.actor!.id,
                  existingClaim.rows[0].user_id,
                  application.rows[0].id,
                  b.universityId,
                  Number(process.env.IDENTITY_HMAC_KEY_VERSION ?? 1),
                  digest,
                ],
              );
              await c.query(
                `UPDATE media_assets SET status='attached',parent_type='student_verification',parent_id=$1 WHERE id=ANY($2::uuid[])`,
                [application.rows[0].id, [b.idFrontMediaId, b.idBackMediaId]],
              );
              await c.query(
                `UPDATE student_profiles SET verification_status='pending',university_id=$1,campus_id=$2,academic_unit_id=$3,batch=$4,updated_at=now() WHERE user_id=$5`,
                [
                  b.universityId,
                  b.campusId,
                  b.academicUnitId,
                  b.batch,
                  req.actor!.id,
                ],
              );
            });
          return reply.code(409).send({
            error: {
              code: "IDENTITY_REVIEW_REQUIRED",
              message: error.message,
            },
          });
        }
        throw error;
      }
      return reply
        .code(201)
        .send({ verification: { id: result.id, status: "pending" } });
    },
  );
  app.get(
    "/api/v1/me/verification",
    { preHandler: requireAuth() },
    async (req) => {
      const { rows } = await query<any>(
        `SELECT id,status,attempt_number,decision_reason_code,additional_info,created_at,reviewed_at,university_id,campus_id,academic_unit_id,batch,full_name_private,student_id_normalized,phone_e164_private FROM student_verifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 5`,
        [req.actor!.id],
      );
      return { applications: rows };
    },
  );
  app.post(
    "/api/v1/admin/verifications/:id/decision",
    { preHandler: requireFounder("verification.decide") },
    async (req, reply) => {
      const { id } = req.params as any;
      const { decision, reasonCode, additionalInfo } = req.body as any;
      if (!["verified", "rejected", "info_requested"].includes(decision))
        return reply.code(400).send({
          error: {
            code: "INVALID_DECISION",
            message: "Choose an allowed verification outcome.",
          },
        });
      if (decision === "rejected" && !reasonCode)
        return reply.code(400).send({
          error: {
            code: "REASON_REQUIRED",
            message: "A rejection reason is required.",
          },
        });
      const info =
        decision === "info_requested"
          ? String(additionalInfo ?? "")
              .trim()
              .slice(0, 1000)
          : null;
      if (decision === "info_requested" && !info)
        return reply.code(400).send({
          error: {
            code: "ADDITIONAL_INFO_REQUIRED",
            message: "Describe what information the student needs to provide.",
          },
        });
      const { rows } = await query<any>(
        `UPDATE student_verifications SET status=$1,decision_reason_code=$2,additional_info=$3,reviewer_id=$4,reviewed_at=now()
      WHERE id=$5 AND status IN ('pending','info_requested') RETURNING user_id,attempt_number`,
        [decision, reasonCode ?? null, info, req.actor!.id, id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Application not found or already decided.",
          },
        });
      const state = decision === "verified" ? "verified" : decision;
      await query(
        "UPDATE student_profiles SET verification_status=$1,updated_at=now() WHERE user_id=$2",
        [state, rows[0].user_id],
      );
      await query(
        "UPDATE student_identity_claims SET status=$1 WHERE verification_id=$2",
        [
          decision === "verified"
            ? "verified"
            : decision === "rejected"
              ? "rejected"
              : "pending",
          id,
        ],
      );
      await audit(
        req.actor!.id,
        `verification.${decision}`,
        "student_verification",
        id,
        "account",
        reasonCode,
        {
          attempt: rows[0].attempt_number,
          additionalInfo: additionalInfo
            ? String(additionalInfo).slice(0, 500)
            : undefined,
        },
      );
      await query(
        `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('verification.decision_made',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
        [
          `verification-decision:${id}:${decision}`,
          JSON.stringify({
            verificationId: id,
            userId: rows[0].user_id,
            decision,
            reasonCode,
          }),
        ],
      );
      return { message: "Verification decision recorded.", decision };
    },
  );
  app.post(
    "/api/v1/admin/users/:id/verification-restriction",
    { preHandler: requireFounder("verification.decide") },
    async (req, reply) => {
      const { id } = req.params as any;
      const { enabled, reasonCode } = req.body as any;
      if (typeof enabled !== "boolean" || !reasonCode)
        return reply.code(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "Enabled state and reason are required.",
          },
        });
      const last = await query<any>(
        `SELECT university_id,student_id_normalized,attempt_number FROM student_verifications WHERE user_id=$1 AND student_id_normalized<>'' ORDER BY created_at DESC LIMIT 1`,
        [id],
      );
      if (!last.rows[0])
        return reply.code(404).send({
          error: {
            code: "VERIFICATION_NOT_FOUND",
            message: "No student identity is available for this account.",
          },
        });
      if (enabled && last.rows[0].attempt_number < 2)
        return reply.code(409).send({
          error: {
            code: "RESTRICTION_NOT_ELIGIBLE",
            message:
              "Verification restriction becomes available after two rejected attempts.",
          },
        });
      await query(
        "UPDATE student_profiles SET verification_restriction_on=$1 WHERE user_id=$2",
        [enabled, id],
      );
      const digest = identityDigest(
        last.rows[0].university_id,
        last.rows[0].student_id_normalized,
      );
      const keyVersion = Number(process.env.IDENTITY_HMAC_KEY_VERSION ?? 1);
      const { rows } = await query<any>(
        `INSERT INTO identity_prevention_hmacs(university_id,key_version,hmac_digest,has_active_hold)
      VALUES($1,$2,$3,$4) ON CONFLICT(university_id,key_version,hmac_digest) DO UPDATE SET has_active_hold=EXCLUDED.has_active_hold,clean_cooldown_until=NULL RETURNING id`,
        [last.rows[0].university_id, keyVersion, digest, enabled],
      );
      if (enabled) {
        await query(
          `INSERT INTO identity_protection_holds(hmac_id,hold_type,reason_code,created_by,next_review_at)
        VALUES($1,'verification_restriction',$2,$3,now()+interval '24 months')`,
          [rows[0].id, reasonCode, req.actor!.id],
        );
      } else {
        await query(
          `UPDATE identity_protection_holds SET cleared_by=$1,cleared_at=now() WHERE hmac_id=$2 AND hold_type='verification_restriction' AND cleared_at IS NULL`,
          [req.actor!.id, rows[0].id],
        );
        await query(
          "UPDATE identity_prevention_hmacs SET has_active_hold=EXISTS(SELECT 1 FROM identity_protection_holds WHERE hmac_id=$1 AND cleared_at IS NULL) WHERE id=$1",
          [rows[0].id],
        );
        await query(
          "DELETE FROM identity_prevention_hmacs WHERE id=$1 AND has_active_hold=false AND NOT EXISTS(SELECT 1 FROM identity_protection_holds WHERE hmac_id=$1)",
          [rows[0].id],
        );
      }
      await audit(
        req.actor!.id,
        `verification_restriction.${enabled ? "enabled" : "disabled"}`,
        "user",
        id,
        "account",
        reasonCode,
      );
      return { message: "Verification restriction updated." };
    },
  );
}
