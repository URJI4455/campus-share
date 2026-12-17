import type { FastifyInstance } from "fastify";
import { query, transaction } from "../db.js";
import { requireAuth, requireFounder } from "../auth.js";
import { audit } from "../audit.js";

export function registerAdminRoutes(app: FastifyInstance) {
  app.get(
    "/api/v1/me/restrictions",
    {
      preHandler: requireAuth({
        allowLoginRestricted: true,
        allowBeforeMfa: true,
      }),
    },
    async (req) => {
      const { rows } = await query<any>(
        `SELECT id,scope,restriction_code,reason_code,reason_text,created_at,expires_at
         FROM account_restrictions WHERE user_id=$1 AND lifted_at IS NULL
           AND (expires_at IS NULL OR expires_at>now()) ORDER BY created_at DESC`,
        [req.actor!.id],
      );
      const appeals = await query<any>(
        `SELECT target_type,target_id FROM appeals WHERE user_id=$1 AND status='pending'`,
        [req.actor!.id],
      );
      const pending = new Set(
        appeals.rows.map((a: any) => `${a.target_type}:${a.target_id}`),
      );
      const [content, verification, holds] = await Promise.all([
        query<any>(
          `SELECT id,'content_removal' AS target_type,title AS label FROM marketplace_listings WHERE owner_user_id=$1 AND status='removed_by_moderation' UNION ALL SELECT id,'content_removal',item_name FROM lost_found_reports WHERE owner_user_id=$1 AND status='removed_by_moderation'`,
          [req.actor!.id],
        ),
        query<any>(
          "SELECT user_id AS id,'verification_restriction' AS target_type,'Verification restriction' AS label FROM student_profiles WHERE user_id=$1 AND verification_restriction_on",
          [req.actor!.id],
        ),
        query<any>(
          `SELECT DISTINCT h.id,'identity_hold' AS target_type,h.reason_code AS label FROM identity_protection_holds h JOIN identity_prevention_hmacs i ON i.id=h.hmac_id JOIN student_identity_claims c ON c.university_id=i.university_id AND c.key_version=i.key_version AND c.hmac_digest=i.hmac_digest WHERE c.user_id=$1 AND h.cleared_at IS NULL`,
          [req.actor!.id],
        ),
      ]);
      return {
        restrictions: rows.map((r: any) => ({
          ...r,
          appealPending: pending.has(`account_restriction:${r.id}`),
        })),
        appealTargets: [
          ...content.rows,
          ...verification.rows,
          ...holds.rows,
        ].map((t: any) => ({
          ...t,
          appealPending: pending.has(`${t.target_type}:${t.id}`),
        })),
      };
    },
  );
  app.get(
    "/api/v1/admin/overview",
    { preHandler: requireAuth({ permission: "analytics.view" }) },
    async () => {
      const [
        accounts,
        verified,
        listings,
        reports,
        openReports,
        appeals,
        delivery,
        workers,
      ] = await Promise.all([
        query<any>(
          "SELECT count(*)::int AS n FROM users WHERE status='active'",
        ),
        query<any>(
          "SELECT count(*)::int AS n FROM student_profiles WHERE verification_status='verified'",
        ),
        query<any>(
          "SELECT count(*)::int AS n FROM marketplace_listings WHERE status IN ('active','unavailable')",
        ),
        query<any>(
          "SELECT count(*)::int AS n FROM lost_found_reports WHERE status='active'",
        ),
        query<any>(
          "SELECT count(*)::int AS n FROM abuse_reports WHERE status IN ('open','under_review')",
        ),
        query<any>(
          "SELECT count(*)::int AS n FROM appeals WHERE status='pending'",
        ),
        query<any>(
          "SELECT count(*) FILTER(WHERE status='sent')::int AS sent,count(*) FILTER(WHERE status='failed')::int AS failed FROM notification_deliveries WHERE created_at>now()-interval '24 hours'",
        ),
        query<any>(
          "SELECT count(*)::int AS n FROM outbox_events WHERE status='pending' AND created_at<now()-interval '5 minutes'",
        ),
      ]);
      return {
        generatedAt: new Date().toISOString(),
        period: "current snapshot",
        metrics: {
          activeAccounts: accounts.rows[0].n,
          verifiedStudents: verified.rows[0].n,
          activeMarketplaceListings: listings.rows[0].n,
          activeLostFoundReports: reports.rows[0].n,
          openAbuseReports: openReports.rows[0].n,
          pendingAppeals: appeals.rows[0].n,
          emailSent24h: delivery.rows[0].sent,
          emailFailed24h: delivery.rows[0].failed,
          outboxDelayed: workers.rows[0].n,
        },
      };
    },
  );
  app.get(
    "/api/v1/admin/users",
    { preHandler: requireAuth({ permission: "reports.review" }) },
    async (req) => {
      const q = String((req.query as any)?.q ?? "")
        .trim()
        .slice(0, 80);
      const { rows } = await query<any>(
        `SELECT u.id,u.username_display,p.verification_status,u.status,ca.name AS campus,u.created_at
      FROM users u LEFT JOIN student_profiles p ON p.user_id=u.id LEFT JOIN campuses ca ON ca.id=p.campus_id
      WHERE $1='' OR u.username_canonical ILIKE $2 OR u.email_canonical ILIKE $2 ORDER BY u.created_at DESC LIMIT 50`,
        [q, `%${q}%`],
      );
      return { users: rows };
    },
  );
  app.get(
    "/api/v1/admin/verifications",
    { preHandler: requireFounder("verification.decide") },
    async () => {
      const { rows } =
        await query<any>(`SELECT v.id,v.user_id,u.username_display,v.full_name_private,v.student_id_normalized,v.phone_e164_private,
      un.name AS university,ca.name AS campus,au.name AS academic_unit,v.batch,v.status,v.attempt_number,v.created_at,v.id_front_media_id,v.id_back_media_id
      FROM student_verifications v JOIN users u ON u.id=v.user_id JOIN universities un ON un.id=v.university_id
      JOIN campuses ca ON ca.id=v.campus_id JOIN academic_units au ON au.id=v.academic_unit_id
      WHERE v.status IN ('pending','info_requested') ORDER BY v.created_at ASC LIMIT 100`);
      return { applications: rows };
    },
  );
  app.get(
    "/api/v1/admin/verifications/history",
    { preHandler: requireFounder("verification.decide") },
    async (req) => {
      const limit = Math.min(
        Math.max(Number((req.query as any)?.limit) || 50, 1),
        100,
      );
      const { rows } = await query<any>(
        `SELECT v.id,v.user_id,u.username_display,v.status,v.attempt_number,v.decision_reason_code,v.additional_info,v.created_at,v.reviewed_at,
          reviewer.username_display AS reviewer_username,un.name AS university,ca.name AS campus,au.name AS academic_unit
         FROM student_verifications v JOIN users u ON u.id=v.user_id
         LEFT JOIN users reviewer ON reviewer.id=v.reviewer_id
         LEFT JOIN universities un ON un.id=v.university_id LEFT JOIN campuses ca ON ca.id=v.campus_id
         LEFT JOIN academic_units au ON au.id=v.academic_unit_id
         WHERE v.status IN ('verified','rejected','superseded') ORDER BY COALESCE(v.reviewed_at,v.created_at) DESC LIMIT $1`,
        [limit],
      );
      return { history: rows };
    },
  );
  app.get(
    "/api/v1/admin/identity-conflicts",
    {
      preHandler: [
        requireFounder("verification.decide"),
        requireAuth({ permission: "evidence.view" }),
      ],
    },
    async () => {
      const { rows } = await query<any>(
        `SELECT c.id,c.status,c.created_at,c.university_id,un.name AS university,
          candidate.username_display AS candidate_username,existing.username_display AS existing_username,
          v.id AS verification_id,v.full_name_private,v.student_id_normalized,v.phone_e164_private,
          v.batch,v.id_front_media_id,v.id_back_media_id
         FROM verification_identity_conflicts c JOIN users candidate ON candidate.id=c.candidate_user_id
         JOIN users existing ON existing.id=c.existing_user_id JOIN universities un ON un.id=c.university_id
         JOIN student_verifications v ON v.id=c.candidate_verification_id
         WHERE c.status='open' ORDER BY c.created_at LIMIT 100`,
      );
      return { conflicts: rows };
    },
  );
  app.post(
    "/api/v1/admin/identity-conflicts/:id/decision",
    { preHandler: requireFounder("verification.decide") },
    async (req, reply) => {
      const { id } = req.params as any;
      const { decision, note } = req.body as any;
      if (
        !["duplicate_confirmed", "identity_not_duplicate"].includes(decision) ||
        !String(note ?? "").trim()
      )
        return reply.code(400).send({
          error: {
            code: "INVALID_DECISION",
            message: "Choose a decision and enter a review note.",
          },
        });
      const { rows } = await transaction(async (c) => {
        const conflict = await c.query<any>(
          `UPDATE verification_identity_conflicts SET status='resolved',resolution_code=$1,resolution_note=$2,reviewer_id=$3,resolved_at=now()
           WHERE id=$4 AND status='open' RETURNING candidate_user_id,existing_user_id,candidate_verification_id`,
          [decision, String(note).trim().slice(0, 1000), req.actor!.id, id],
        );
        if (conflict.rows[0]) {
          const isDuplicate = decision === "duplicate_confirmed";
          await c.query(
            `UPDATE student_verifications SET status=$1,decision_reason_code=$2,additional_info=$3,reviewer_id=$4,reviewed_at=now()
             WHERE id=$5`,
            [
              isDuplicate ? "rejected" : "info_requested",
              isDuplicate ? "possible_duplicate_identity" : null,
              isDuplicate
                ? null
                : "We could not confirm that the other account represents the same student. Check your university, campus, and student ID, then resubmit. Contact support if the issue continues.",
              req.actor!.id,
              conflict.rows[0].candidate_verification_id,
            ],
          );
          await c.query(
            `UPDATE student_profiles SET verification_status=$1,updated_at=now() WHERE user_id=$2`,
            [
              isDuplicate ? "rejected" : "info_requested",
              conflict.rows[0].candidate_user_id,
            ],
          );
        }
        return conflict;
      });
      if (!rows[0])
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Open identity conflict not found.",
          },
        });
      await audit(
        req.actor!.id,
        "identity_conflict.resolved",
        "verification_identity_conflict",
        id,
        undefined,
        decision,
        {
          candidateUserId: rows[0].candidate_user_id,
          existingUserId: rows[0].existing_user_id,
        },
      );
      return { conflict: { id, decision } };
    },
  );
  app.get(
    "/api/v1/admin/reports",
    { preHandler: requireAuth({ permission: "reports.review" }) },
    async (req) => {
      const status = String((req.query as any)?.status ?? "open");
      const { rows } = await query<any>(
        `SELECT r.*,u.username_display AS reporter_username FROM abuse_reports r
      JOIN users u ON u.id=r.reporter_user_id WHERE ($1='all' OR r.status=$1) ORDER BY r.created_at ASC LIMIT 100`,
        [status],
      );
      return { reports: rows };
    },
  );
  app.post(
    "/api/v1/reports",
    {
      preHandler: requireAuth({ verified: true }),
      config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
    },
    async (req, reply) => {
      const b = req.body as any;
      if (
        !["listing", "lf_report", "profile"].includes(b?.targetType) ||
        !b?.targetId ||
        !b?.violationCode
      )
        return reply.code(400).send({
          error: {
            code: "INVALID_REPORT",
            message: "Target and reason are required.",
          },
        });
      const table =
        b.targetType === "listing"
          ? "marketplace_listings"
          : b.targetType === "lf_report"
            ? "lost_found_reports"
            : "users";
      const { rowCount } = await query(`SELECT 1 FROM ${table} WHERE id=$1`, [
        b.targetId,
      ]);
      if (!rowCount)
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Reported content was not found.",
          },
        });
      const duplicate = await query(
        `SELECT 1 FROM abuse_reports WHERE reporter_user_id=$1 AND target_type=$2 AND target_id=$3 AND created_at>now()-interval '24 hours'`,
        [req.actor!.id, b.targetType, b.targetId],
      );
      if (duplicate.rowCount)
        return reply.code(409).send({
          error: {
            code: "DUPLICATE_REPORT",
            message:
              "You recently reported this content. The existing report is under review.",
          },
        });
      const { rows } = await query<any>(
        `INSERT INTO abuse_reports(reporter_user_id,target_type,target_id,violation_code,description)
      VALUES($1,$2,$3,$4,$5) RETURNING id,status`,
        [
          req.actor!.id,
          b.targetType,
          b.targetId,
          b.violationCode,
          String(b.description ?? "").slice(0, 500) || null,
        ],
      );
      await query(
        `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('moderation.report_submitted',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
        [`report:${rows[0].id}`, JSON.stringify({ reportId: rows[0].id })],
      );
      return reply.code(201).send({
        report: rows[0],
        message:
          "Report received. A report does not automatically restrict an account.",
      });
    },
  );
  app.post(
    "/api/v1/admin/reports/:id/triage",
    { preHandler: requireAuth({ permission: "reports.review" }) },
    async (req, reply) => {
      const { id } = req.params as any;
      const { status } = req.body as any;
      if (!["under_review", "dismissed"].includes(status))
        return reply.code(400).send({
          error: {
            code: "INVALID_STATUS",
            message: "Choose a valid report status.",
          },
        });
      const { rows } = await query<any>(
        "UPDATE abuse_reports SET status=$1,reviewer_id=$2 WHERE id=$3 RETURNING id,status,target_type,target_id",
        [status, req.actor!.id, id],
      );
      if (!rows[0])
        return reply
          .code(404)
          .send({ error: { code: "NOT_FOUND", message: "Report not found." } });
      await audit(
        req.actor!.id,
        "abuse_report.triaged",
        "abuse_report",
        id,
        rows[0].target_type,
      );
      return { report: rows[0] };
    },
  );
  app.get(
    "/api/v1/admin/restrictions",
    { preHandler: requireFounder("account.restrict") },
    async () => {
      const { rows } = await query<any>(
        `SELECT r.id,r.user_id,u.username_display,r.scope,r.restriction_code,r.reason_code,r.reason_text,r.created_at,r.expires_at
         FROM account_restrictions r JOIN users u ON u.id=r.user_id WHERE r.lifted_at IS NULL
           AND (r.expires_at IS NULL OR r.expires_at>now()) ORDER BY r.created_at DESC LIMIT 200`,
      );
      return { restrictions: rows };
    },
  );
  app.post(
    "/api/v1/admin/restrictions",
    { preHandler: requireFounder("account.restrict") },
    async (req, reply) => {
      const b = req.body as any;
      const allowed = [
        "block_platform_access",
        "block_marketplace_access",
        "block_marketplace_publish",
        "hide_marketplace_posts",
        "block_lost_found_access",
        "block_lost_found_publish",
        "hide_lost_found_posts",
        "hide_public_profile",
        "block_contact_view",
        "hide_own_contact",
        "restrict_account_login",
      ];
      if (!b?.userId || !allowed.includes(b.restrictionCode) || !b.reasonCode)
        return reply.code(400).send({
          error: {
            code: "INVALID_RESTRICTION",
            message: "Choose a supported restriction and provide a reason.",
          },
        });
      const scope =
        b.restrictionCode === "block_platform_access"
          ? "platform"
          : b.restrictionCode === "restrict_account_login"
            ? "login"
            : b.restrictionCode.includes("marketplace")
              ? "marketplace"
              : b.restrictionCode.includes("lost_found")
                ? "lost_found"
                : "function";
      let expiresAt: Date | null = null;
      if (
        b.expiresAt !== undefined &&
        b.expiresAt !== null &&
        b.expiresAt !== ""
      ) {
        expiresAt = new Date(b.expiresAt);
        if (
          !Number.isFinite(expiresAt.getTime()) ||
          expiresAt.getTime() <= Date.now()
        )
          return reply.code(400).send({
            error: {
              code: "INVALID_EXPIRY",
              message: "Restriction expiry must be a valid future date.",
            },
          });
      }
      const result = await transaction(async (c) => {
        const { rows } = await c.query<any>(
          `INSERT INTO account_restrictions(user_id,scope,restriction_code,reason_code,reason_text,created_by,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [
            b.userId,
            scope,
            b.restrictionCode,
            b.reasonCode,
            String(b.reasonText ?? "").slice(0, 500) || null,
            req.actor!.id,
            expiresAt,
          ],
        );
        const service =
          b.restrictionCode === "hide_marketplace_posts"
            ? "marketplace"
            : b.restrictionCode === "hide_lost_found_posts"
              ? "lost_found"
              : null;
        if (service) {
          const table =
            service === "marketplace"
              ? "marketplace_listings"
              : "lost_found_reports";
          await c.query(
            `UPDATE ${table} SET status_before_enforcement=status,status='hidden_by_enforcement' WHERE owner_user_id=$1 AND status IN ('active','unavailable')`,
            [b.userId],
          );
          const parent =
            service === "marketplace"
              ? "marketplace_listing"
              : "lost_found_report";
          await c.query(
            "UPDATE media_assets SET status='hidden' WHERE owner_user_id=$1 AND tier='tier2_student' AND parent_type=$2 AND status='attached'",
            [b.userId, parent],
          );
        }
        await c.query(
          `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('enforcement.restriction_changed',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
          [
            `restriction:${rows[0].id}`,
            JSON.stringify({
              restrictionId: rows[0].id,
              userId: b.userId,
              scope,
              active: true,
            }),
          ],
        );
        return rows[0];
      });
      await audit(
        req.actor!.id,
        "restriction.applied",
        "user",
        b.userId,
        scope,
        b.reasonCode,
        { restrictionId: result.id, restrictionCode: b.restrictionCode },
      );
      return reply.code(201).send({ restriction: { id: result.id } });
    },
  );
  app.post(
    "/api/v1/admin/restrictions/:id/lift",
    { preHandler: requireFounder("account.restrict") },
    async (req, reply) => {
      const { id } = req.params as any;
      const { reasonCode } = req.body as any;
      if (!reasonCode)
        return reply.code(400).send({
          error: {
            code: "REASON_REQUIRED",
            message: "A reason is required.",
          },
        });
      const { rows } = await query<any>(
        `UPDATE account_restrictions SET lifted_at=now(),lifted_by=$1 WHERE id=$2 AND lifted_at IS NULL RETURNING user_id,scope,restriction_code`,
        [req.actor!.id, id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Active restriction not found.",
          },
        });
      if (
        rows[0].restriction_code === "hide_marketplace_posts" ||
        rows[0].restriction_code === "hide_lost_found_posts"
      ) {
        const table =
          rows[0].scope === "marketplace"
            ? "marketplace_listings"
            : "lost_found_reports";
        const otherHide = await query(
          "SELECT 1 FROM account_restrictions WHERE user_id=$1 AND restriction_code=$2 AND id<>$3 AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at>now()) LIMIT 1",
          [rows[0].user_id, rows[0].restriction_code, id],
        );
        if (!otherHide.rowCount)
          await query(
            `UPDATE ${table} SET status=COALESCE(status_before_enforcement,'active'),status_before_enforcement=NULL WHERE owner_user_id=$1 AND status='hidden_by_enforcement' AND expires_at>now()`,
            [rows[0].user_id],
          );
        const parent =
          rows[0].scope === "marketplace"
            ? "marketplace_listing"
            : "lost_found_report";
        await query(
          "UPDATE media_assets SET status='attached' WHERE owner_user_id=$1 AND tier='tier2_student' AND parent_type=$2 AND status='hidden' AND purge_after_at IS NULL AND NOT EXISTS(SELECT 1 FROM account_restrictions r WHERE r.user_id=$1 AND r.restriction_code=$3 AND r.lifted_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>now()))",
          [rows[0].user_id, parent, rows[0].restriction_code],
        );
      }
      await audit(
        req.actor!.id,
        "restriction.lifted",
        "user",
        rows[0].user_id,
        rows[0].scope,
        reasonCode,
        { restrictionId: id },
      );
      return { message: "Restriction lifted." };
    },
  );
  app.post(
    "/api/v1/admin/users/:id/identity-holds",
    { preHandler: requireFounder("identity_hold.manage") },
    async (req, reply) => {
      const { id: userId } = req.params as any;
      const { reasonCode, reasonText } = req.body as any;
      if (!reasonCode)
        return reply.code(400).send({
          error: {
            code: "REASON_REQUIRED",
            message:
              "A reason is required for a formal identity-protection hold.",
          },
        });
      const identity = await query<any>(
        `SELECT university_id,student_id_normalized FROM student_verifications WHERE user_id=$1 AND student_id_normalized<>'' ORDER BY created_at DESC LIMIT 1`,
        [userId],
      );
      if (!identity.rows[0])
        return reply.code(404).send({
          error: {
            code: "IDENTITY_NOT_FOUND",
            message: "No student identity is available for this account.",
          },
        });
      const digest = (await import("../security.js")).identityDigest(
        identity.rows[0].university_id,
        identity.rows[0].student_id_normalized,
      );
      const { rows } = await query<any>(
        `INSERT INTO identity_prevention_hmacs(university_id,key_version,hmac_digest,has_active_hold)
      VALUES($1,$2,$3,true) ON CONFLICT(university_id,key_version,hmac_digest) DO UPDATE SET has_active_hold=true,clean_cooldown_until=NULL RETURNING id`,
        [
          identity.rows[0].university_id,
          Number(process.env.IDENTITY_HMAC_KEY_VERSION ?? 1),
          digest,
        ],
      );
      const hold = await query<any>(
        `INSERT INTO identity_protection_holds(hmac_id,hold_type,reason_code,reason_text,created_by,next_review_at)
      VALUES($1,'identity_abuse',$2,$3,$4,now()+interval '24 months') RETURNING id`,
        [
          rows[0].id,
          reasonCode,
          String(reasonText ?? "").slice(0, 500) || null,
          req.actor!.id,
        ],
      );
      await audit(
        req.actor!.id,
        "identity_hold.created",
        "identity_hold",
        hold.rows[0].id,
        "account",
        reasonCode,
        { userId },
      );
      return reply.code(201).send({
        hold: {
          id: hold.rows[0].id,
          nextReviewAt: new Date(Date.now() + 24 * 30 * 86400000).toISOString(),
        },
      });
    },
  );
  app.post(
    "/api/v1/admin/identity-holds/:id/lift",
    { preHandler: requireFounder("identity_hold.manage") },
    async (req, reply) => {
      const { id } = req.params as any;
      const { reasonCode } = req.body as any;
      if (!reasonCode)
        return reply.code(400).send({
          error: {
            code: "REASON_REQUIRED",
            message: "A clearance reason is required.",
          },
        });
      const { rows } = await query<any>(
        `UPDATE identity_protection_holds SET cleared_by=$1,cleared_at=now() WHERE id=$2 AND cleared_at IS NULL RETURNING hmac_id`,
        [req.actor!.id, id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Active identity hold not found.",
          },
        });
      await query(
        "UPDATE identity_prevention_hmacs SET has_active_hold=EXISTS(SELECT 1 FROM identity_protection_holds WHERE hmac_id=$1 AND cleared_at IS NULL),clean_cooldown_until=CASE WHEN EXISTS(SELECT 1 FROM identity_protection_holds WHERE hmac_id=$1 AND cleared_at IS NULL) THEN NULL ELSE now()+interval '30 days' END WHERE id=$1",
        [rows[0].hmac_id],
      );
      await audit(
        req.actor!.id,
        "identity_hold.cleared",
        "identity_hold",
        id,
        "account",
        reasonCode,
      );
      return {
        message:
          "Identity-protection hold cleared. Any clean deletion cooldown starts now.",
      };
    },
  );
  app.get(
    "/api/v1/admin/identity-hold-reviews",
    { preHandler: requireFounder("identity_hold.manage") },
    async () => {
      const { rows } = await query<any>(
        `SELECT h.id,h.hold_type,h.reason_code,h.reason_text,h.next_review_at,
          i.university_id,un.name AS university
         FROM identity_protection_holds h JOIN identity_prevention_hmacs i ON i.id=h.hmac_id
         LEFT JOIN universities un ON un.id=i.university_id
         WHERE h.cleared_at IS NULL AND (h.review_status='due' OR h.next_review_at<=now())
         ORDER BY h.next_review_at LIMIT 100`,
      );
      return { reviews: rows };
    },
  );
  app.get(
    "/api/v1/admin/identity-holds",
    { preHandler: requireFounder("identity_hold.manage") },
    async () => {
      const { rows } = await query<any>(
        `SELECT h.id,h.hold_type,h.reason_code,h.reason_text,h.created_at,h.next_review_at,h.review_status,un.name AS university
         FROM identity_protection_holds h JOIN identity_prevention_hmacs i ON i.id=h.hmac_id
         LEFT JOIN universities un ON un.id=i.university_id WHERE h.cleared_at IS NULL ORDER BY h.created_at DESC LIMIT 200`,
      );
      return { holds: rows };
    },
  );
  app.post(
    "/api/v1/admin/identity-holds/:id/review",
    { preHandler: requireFounder("identity_hold.manage") },
    async (req, reply) => {
      const { id } = req.params as any;
      const { outcome, reasonCode } = req.body as any;
      if (!["retained", "cleared"].includes(outcome) || !reasonCode)
        return reply.code(400).send({
          error: {
            code: "INVALID_REVIEW",
            message: "Choose retained or cleared and provide a reason.",
          },
        });
      const { rows } = await query<any>(
        `UPDATE identity_protection_holds SET review_status=$1,last_reviewed_at=now(),
          next_review_at=CASE WHEN $1='retained' THEN now()+interval '24 months' ELSE next_review_at END,
          cleared_by=CASE WHEN $1='cleared' THEN $2 ELSE cleared_by END,
          cleared_at=CASE WHEN $1='cleared' THEN now() ELSE cleared_at END
         WHERE id=$3 AND cleared_at IS NULL RETURNING hmac_id,hold_type`,
        [outcome, req.actor!.id, id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Open identity hold not found.",
          },
        });
      if (outcome === "cleared")
        await query(
          `UPDATE identity_prevention_hmacs SET has_active_hold=EXISTS(SELECT 1 FROM identity_protection_holds WHERE hmac_id=$1 AND cleared_at IS NULL),clean_cooldown_until=CASE WHEN EXISTS(SELECT 1 FROM identity_protection_holds WHERE hmac_id=$1 AND cleared_at IS NULL) THEN NULL ELSE now()+interval '30 days' END WHERE id=$1`,
          [rows[0].hmac_id],
        );
      await audit(
        req.actor!.id,
        "identity_hold.reviewed",
        "identity_hold",
        id,
        undefined,
        reasonCode,
        { outcome },
      );
      return { review: { id, outcome } };
    },
  );
  app.get(
    "/api/v1/admin/platform-settings",
    { preHandler: requireFounder("account.restrict") },
    async () => {
      const [settings, geofences] = await Promise.all([
        query<any>(
          "SELECT setting_key,setting_value FROM platform_settings ORDER BY setting_key",
        ),
        query<any>(
          "SELECT service_key,enabled,config_json FROM service_geofence_configs ORDER BY service_key",
        ),
      ]);
      return { settings: settings.rows, geofences: geofences.rows };
    },
  );
  app.patch(
    "/api/v1/admin/platform-settings",
    { preHandler: requireFounder("account.restrict") },
    async (req, reply) => {
      const b = req.body as any;
      if (b.usernameCooldownDays !== undefined) {
        const days = Number(b.usernameCooldownDays);
        if (!Number.isInteger(days) || days < 0 || days > 365)
          return reply.code(400).send({
            error: {
              code: "INVALID_SETTING",
              message: "Username cooldown must be from 0 to 365 days.",
            },
          });
        await query(
          `INSERT INTO platform_settings(setting_key,setting_value,updated_by) VALUES('username_cooldown_days',$1::jsonb,$2) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_by=EXCLUDED.updated_by,updated_at=now()`,
          [JSON.stringify(days), req.actor!.id],
        );
      }
      if (
        b.geofence &&
        ["marketplace", "lost_found"].includes(b.geofence.serviceKey) &&
        typeof b.geofence.enabled === "boolean"
      ) {
        await query(
          `UPDATE service_geofence_configs SET enabled=$1,config_json=$2::jsonb,updated_by=$3,updated_at=now() WHERE service_key=$4`,
          [
            b.geofence.enabled,
            JSON.stringify(b.geofence.config ?? {}),
            req.actor!.id,
            b.geofence.serviceKey,
          ],
        );
      }
      await audit(
        req.actor!.id,
        "platform.settings_updated",
        "platform",
        undefined,
        undefined,
        undefined,
        {
          usernameCooldownDays: b.usernameCooldownDays,
          geofenceService: b.geofence?.serviceKey,
        },
      );
      return { message: "Platform settings saved." };
    },
  );
  app.post(
    "/api/v1/me/appeals",
    {
      preHandler: requireAuth({
        allowLoginRestricted: true,
        allowBeforeMfa: true,
      }),
    },
    async (req, reply) => {
      const b = req.body as any;
      if (
        ![
          "content_removal",
          "account_restriction",
          "verification_restriction",
          "identity_hold",
        ].includes(b?.targetType) ||
        !b?.targetId ||
        !String(b.message ?? "").trim()
      )
        return reply.code(400).send({
          error: {
            code: "INVALID_APPEAL",
            message: "Choose an eligible decision and provide your appeal.",
          },
        });
      let target: any;
      if (b.targetType === "content_removal")
        target = await query<any>(
          `SELECT id,updated_at AS decision_at FROM marketplace_listings WHERE id=$1 AND owner_user_id=$2 AND status='removed_by_moderation'
      UNION ALL SELECT id,updated_at FROM lost_found_reports WHERE id=$1 AND owner_user_id=$2 AND status='removed_by_moderation' LIMIT 1`,
          [b.targetId, req.actor!.id],
        );
      if (b.targetType === "account_restriction")
        target = await query<any>(
          "SELECT id,created_at AS decision_at FROM account_restrictions WHERE id=$1 AND user_id=$2 AND lifted_at IS NULL",
          [b.targetId, req.actor!.id],
        );
      if (b.targetType === "verification_restriction")
        target = await query<any>(
          `SELECT a.target_id AS id,a.created_at AS decision_at FROM admin_audit_log a JOIN student_profiles p ON p.user_id=a.target_id
      WHERE a.target_type='user' AND a.target_id=$1 AND a.action='verification_restriction.enabled' AND p.verification_restriction_on ORDER BY a.created_at DESC LIMIT 1`,
          [req.actor!.id],
        );
      if (b.targetType === "identity_hold")
        target = await query<any>(
          `SELECT h.id,h.created_at AS decision_at FROM identity_protection_holds h
      JOIN identity_prevention_hmacs i ON i.id=h.hmac_id JOIN student_identity_claims c ON c.university_id=i.university_id AND c.key_version=i.key_version AND c.hmac_digest=i.hmac_digest
      WHERE h.id=$1 AND c.user_id=$2 AND h.cleared_at IS NULL`,
          [b.targetId, req.actor!.id],
        );
      if (!target?.rows?.[0])
        return reply.code(404).send({
          error: {
            code: "DECISION_NOT_APPEALABLE",
            message: "This decision is not available for appeal.",
          },
        });
      if (
        new Date(target.rows[0].decision_at).getTime() <
        Date.now() - 14 * 86400000
      )
        return reply.code(400).send({
          error: {
            code: "APPEAL_DEADLINE_PASSED",
            message: "The 14-day appeal period has ended.",
          },
        });
      try {
        const { rows } = await query<any>(
          `INSERT INTO appeals(user_id,target_type,target_id,message) VALUES($1,$2,$3,$4) RETURNING id,status,created_at`,
          [
            req.actor!.id,
            b.targetType,
            b.targetId,
            String(b.message).slice(0, 2000),
          ],
        );
        await query(
          `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('appeal.submitted',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
          [
            `appeal:${rows[0].id}`,
            JSON.stringify({ appealId: rows[0].id, userId: req.actor!.id }),
          ],
        );
        return reply.code(201).send({ appeal: rows[0] });
      } catch (e: any) {
        if (e.code === "23505")
          return reply.code(409).send({
            error: {
              code: "APPEAL_EXISTS",
              message:
                "An appeal has already been submitted for this decision.",
            },
          });
        throw e;
      }
    },
  );
  app.post(
    "/api/v1/admin/appeals/:id/decision",
    { preHandler: requireFounder("appeals.decide") },
    async (req, reply) => {
      const { id } = req.params as any;
      const { decision, reasonCode } = req.body as any;
      if (!["upheld", "overturned"].includes(decision) || !reasonCode)
        return reply.code(400).send({
          error: {
            code: "INVALID_DECISION",
            message: "Choose an outcome and reason.",
          },
        });
      const { rows } = await query<any>(
        `UPDATE appeals SET status=$1,decided_by=$2,decision_reason_code=$3,decided_at=now()
      WHERE id=$4 AND status='pending' RETURNING user_id,target_type,target_id`,
        [decision, req.actor!.id, reasonCode, id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Pending appeal not found." },
        });
      if (
        decision === "overturned" &&
        rows[0].target_type === "content_removal"
      ) {
        await query(
          `UPDATE marketplace_listings SET status='active' WHERE id=$1 AND status='removed_by_moderation' AND expires_at>now()`,
          [rows[0].target_id],
        );
        await query(
          `UPDATE lost_found_reports SET status='active' WHERE id=$1 AND status='removed_by_moderation' AND expires_at>now()`,
          [rows[0].target_id],
        );
        await query(
          "UPDATE media_assets SET status='attached',purge_after_at=NULL WHERE parent_id=$1 AND status='hidden' AND purge_after_at>now()",
          [rows[0].target_id],
        );
      }
      if (rows[0].target_type === "content_removal" && decision === "upheld")
        await query(
          "UPDATE media_assets SET purge_after_at=now()+interval '30 days' WHERE parent_id=$1 AND status='hidden'",
          [rows[0].target_id],
        );
      if (
        decision === "overturned" &&
        rows[0].target_type === "account_restriction"
      ) {
        const restriction = await query<any>(
          `UPDATE account_restrictions SET lifted_by=$1,lifted_at=now() WHERE id=$2 AND user_id=$3 RETURNING scope,restriction_code`,
          [req.actor!.id, rows[0].target_id, rows[0].user_id],
        );
        if (
          restriction.rows[0]?.restriction_code === "hide_marketplace_posts" ||
          restriction.rows[0]?.restriction_code === "hide_lost_found_posts"
        ) {
          const table =
            restriction.rows[0].scope === "marketplace"
              ? "marketplace_listings"
              : "lost_found_reports";
          const parent =
            restriction.rows[0].scope === "marketplace"
              ? "marketplace_listing"
              : "lost_found_report";
          const otherHide = await query(
            "SELECT 1 FROM account_restrictions WHERE user_id=$1 AND restriction_code=$2 AND id<>$3 AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at>now()) LIMIT 1",
            [
              rows[0].user_id,
              restriction.rows[0].restriction_code,
              rows[0].target_id,
            ],
          );
          if (!otherHide.rowCount) {
            await query(
              `UPDATE ${table} SET status=COALESCE(status_before_enforcement,'active'),status_before_enforcement=NULL WHERE owner_user_id=$1 AND status='hidden_by_enforcement' AND expires_at>now()`,
              [rows[0].user_id],
            );
            await query(
              "UPDATE media_assets SET status='attached' WHERE owner_user_id=$1 AND parent_type=$2 AND status='hidden' AND purge_after_at IS NULL",
              [rows[0].user_id, parent],
            );
          }
        }
      }
      if (
        decision === "overturned" &&
        rows[0].target_type === "verification_restriction"
      ) {
        await query(
          "UPDATE student_profiles SET verification_restriction_on=false WHERE user_id=$1",
          [rows[0].user_id],
        );
        await query(
          `UPDATE identity_protection_holds h SET cleared_by=$1,cleared_at=now() FROM student_identity_claims c WHERE c.user_id=$2 AND h.hold_type='verification_restriction' AND h.cleared_at IS NULL AND h.hmac_id IN (SELECT i.id FROM identity_prevention_hmacs i WHERE i.university_id=c.university_id AND i.key_version=c.key_version AND i.hmac_digest=c.hmac_digest)`,
          [req.actor!.id, rows[0].user_id],
        );
      }
      if (decision === "overturned" && rows[0].target_type === "identity_hold")
        await query(
          "UPDATE identity_protection_holds SET cleared_by=$1,cleared_at=now() WHERE id=$2 AND cleared_at IS NULL",
          [req.actor!.id, rows[0].target_id],
        );
      await audit(
        req.actor!.id,
        "appeal.decided",
        "appeal",
        id,
        undefined,
        reasonCode,
        { decision },
      );
      await query(
        `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('appeal.decided',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
        [
          `appeal-decision:${id}`,
          JSON.stringify({ appealId: id, userId: rows[0].user_id, decision }),
        ],
      );
      return { appeal: { id, status: decision } };
    },
  );
  app.get(
    "/api/v1/admin/appeals",
    { preHandler: requireFounder("appeals.decide") },
    async () => {
      const { rows } = await query<any>(
        `SELECT id,user_id,target_type,target_id,message,status,created_at FROM appeals WHERE status='pending' ORDER BY created_at ASC LIMIT 100`,
      );
      return { appeals: rows };
    },
  );
  app.get(
    "/api/v1/admin/audit",
    { preHandler: requireAuth({ permission: "audit.view" }) },
    async (req) => {
      const limit = Math.min(
        Math.max(Number((req.query as any)?.limit) || 50, 1),
        100,
      );
      const { rows } = await query<any>(
        `SELECT a.id,a.actor_user_id,u.username_display AS actor,a.action,a.target_type,a.target_id,a.service,a.reason_code,a.before_after,a.created_at
      FROM admin_audit_log a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.created_at DESC LIMIT $1`,
        [limit],
      );
      return { entries: rows };
    },
  );
  app.get(
    "/api/v1/admin/analytics/summary",
    { preHandler: requireAuth({ permission: "analytics.view" }) },
    async (req) => {
      const days = Math.min(
        Math.max(Number((req.query as any)?.days) || 7, 1),
        90,
      );
      const { rows } = await query<any>(
        `SELECT date_trunc('day',occurred_at AT TIME ZONE 'Africa/Addis_Ababa')::date AS day,event_name,count(*)::int AS count,
      count(DISTINCT actor_ref)::int AS unique_actors FROM analytics_events WHERE occurred_at>now()-($1::text||' days')::interval
      GROUP BY 1,2 ORDER BY 1,2`,
        [days],
      );
      return { timezone: "Africa/Addis_Ababa", days, metrics: rows };
    },
  );
}
