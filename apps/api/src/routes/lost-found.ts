import type { FastifyInstance } from "fastify";
import { query, transaction } from "../db.js";
import { requireAuth } from "../auth.js";
import {
  listingExpiration,
  isValidCalendarDate,
  matchScore,
  validateLostFound,
  type ReportType,
} from "../policy.js";
import { audit } from "../audit.js";

export function registerLostFoundRoutes(app: FastifyInstance) {
  app.get(
    "/api/v1/lost-found/reports",
    {
      preHandler: requireAuth({
        verified: true,
        service: "lost_found",
        action: "view",
      }),
    },
    async (req) => {
      const q = req.query as any;
      const values: any[] = [];
      const where = ["r.status='active'", "c.module='lost_found'"];
      if (["lost", "found"].includes(q.type)) {
        values.push(q.type);
        where.push(`r.report_type=$${values.length}`);
      }
      if (q.category) {
        values.push(q.category);
        where.push(`r.category_id=$${values.length}`);
      }
      if (q.campus) {
        values.push(q.campus);
        where.push(`r.campus_id=$${values.length}`);
      }
      if (q.q) {
        values.push(`%${String(q.q).slice(0, 80)}%`);
        where.push(
          `(r.item_name ILIKE $${values.length} OR r.description ILIKE $${values.length} OR r.location_text ILIKE $${values.length})`,
        );
      }
      values.push(Math.min(Math.max(Number(q.limit) || 20, 1), 50));
      const { rows } = await query<any>(
        `SELECT r.id,r.owner_user_id,r.report_type,r.item_name,r.description,r.location_text,r.event_date,r.expires_at,r.created_at,
      c.name AS category,ca.name AS campus,u.username_display AS owner_username,ma.id AS image_id,
      (p.verification_status='verified') AS owner_verified,p.avatar_media_id AS owner_avatar_id
      FROM lost_found_reports r JOIN categories c ON c.id=r.category_id JOIN campuses ca ON ca.id=r.campus_id JOIN users u ON u.id=r.owner_user_id
      LEFT JOIN student_profiles p ON p.user_id=u.id
      LEFT JOIN report_media rm ON rm.report_id=r.id LEFT JOIN media_assets ma ON ma.id=rm.media_id AND ma.status='attached'
      WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC LIMIT $${values.length}`,
        values,
      );
      return { reports: rows };
    },
  );
  app.post(
    "/api/v1/lost-found/reports",
    {
      preHandler: requireAuth({
        verified: true,
        service: "lost_found",
        action: "publish",
      }),
    },
    async (req, reply) => {
      const b = req.body as any;
      const reportType = String(b?.reportType ?? "") as ReportType;
      if (!["lost", "found"].includes(reportType))
        return reply.code(400).send({
          error: {
            code: "INVALID_REPORT_TYPE",
            message: "Choose Lost or Found.",
          },
        });
      const mediaIds = Array.isArray(b.mediaIds) ? b.mediaIds : [];
      const phone = String(b.phone ?? "").trim() || null;
      const telegram = String(b.telegram ?? "").trim() || null;
      const errors = validateLostFound({
        reportType,
        description: String(b.description ?? ""),
        imageCount: mediaIds.length,
        location: String(b.location ?? ""),
        phone,
        telegram,
      });
      if (errors.length)
        return reply.code(400).send({
          error: {
            code: "INVALID_REPORT",
            message: errors[0],
            fields: errors,
          },
        });
      const itemName = String(b.itemName ?? "").trim();
      if (itemName.length < 2 || itemName.length > 120)
        return reply.code(400).send({
          error: {
            code: "INVALID_ITEM_NAME",
            message: "Item name must be 2 to 120 characters.",
          },
        });
      const eventDate = b.eventDate;
      if (
        !isValidCalendarDate(eventDate) ||
        eventDate > new Date().toISOString().slice(0, 10)
      )
        return reply.code(400).send({
          error: {
            code: "INVALID_DATE",
            message: "Enter a valid date that is not in the future.",
          },
        });
      const profile = await query<any>(
        "SELECT campus_id FROM student_profiles WHERE user_id=$1 AND verification_status='verified'",
        [req.actor!.id],
      );
      if (!profile.rows[0]?.campus_id)
        return reply.code(403).send({
          error: {
            code: "CAMPUS_REQUIRED",
            message: "Complete your student profile before publishing.",
          },
        });
      const category = await query<any>(
        "SELECT id FROM categories WHERE id=$1 AND module='lost_found' AND is_active=true",
        [b.categoryId],
      );
      if (!category.rowCount)
        return reply.code(400).send({
          error: {
            code: "INVALID_CATEGORY",
            message: "Choose an active Lost & Found category.",
          },
        });
      if (mediaIds.length) {
        const media = await query<any>(
          `SELECT id FROM media_assets WHERE id=ANY($1::uuid[]) AND owner_user_id=$2 AND tier='tier2_student' AND status='staged'`,
          [mediaIds, req.actor!.id],
        );
        if (media.rowCount !== mediaIds.length)
          return reply.code(400).send({
            error: {
              code: "INVALID_MEDIA",
              message: "The image is unavailable.",
            },
          });
      }
      const expiry = listingExpiration();
      const report = await transaction(async (c) => {
        const { rows } = await c.query<any>(
          `INSERT INTO lost_found_reports(owner_user_id,campus_id,category_id,report_type,item_name,description,location_text,event_date,contact_phone_private,contact_telegram_private,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [
            req.actor!.id,
            profile.rows[0].campus_id,
            b.categoryId,
            reportType,
            itemName,
            String(b.description).trim(),
            String(b.location).trim(),
            b.eventDate,
            phone,
            telegram,
            expiry,
          ],
        );
        if (mediaIds[0]) {
          await c.query(
            "INSERT INTO report_media(report_id,media_id) VALUES($1,$2)",
            [rows[0].id, mediaIds[0]],
          );
          await c.query(
            "UPDATE media_assets SET status='attached',parent_type='lost_found_report',parent_id=$1 WHERE id=$2",
            [rows[0].id, mediaIds[0]],
          );
        }
        await c.query(
          `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('lost_found.report_published',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
          [
            `lf-published:${rows[0].id}`,
            JSON.stringify({ reportId: rows[0].id, actorRef: req.actor!.id }),
          ],
        );
        return rows[0];
      });
      await refreshMatches(report.id, reportType);
      return reply.code(201).send({
        report: { id: report.id, status: "active", expiresAt: expiry },
      });
    },
  );
  app.get(
    "/api/v1/lost-found/reports/:id",
    {
      preHandler: requireAuth({
        verified: true,
        service: "lost_found",
        action: "view",
      }),
    },
    async (req, reply) => {
      const { id } = req.params as any;
      const { rows } = await query<any>(
        `SELECT r.id,r.owner_user_id,r.report_type,r.item_name,r.description,r.location_text,r.event_date,r.status,r.expires_at,r.created_at,c.name AS category,ca.name AS campus,u.username_display AS owner_username,ma.id AS image_id,
      (p.verification_status='verified') AS owner_verified,p.avatar_media_id AS owner_avatar_id
      FROM lost_found_reports r JOIN categories c ON c.id=r.category_id JOIN campuses ca ON ca.id=r.campus_id JOIN users u ON u.id=r.owner_user_id
      LEFT JOIN student_profiles p ON p.user_id=u.id
      LEFT JOIN report_media rm ON rm.report_id=r.id LEFT JOIN media_assets ma ON ma.id=rm.media_id AND ma.status='attached'
      WHERE r.id=$1 AND r.status='active'`,
        [id],
      );
      if (!rows[0])
        return reply
          .code(404)
          .send({ error: { code: "NOT_FOUND", message: "Report not found." } });
      await query(
        `INSERT INTO analytics_events(event_id,event_name,occurred_at,source_service,actor_ref,target_ref,event_properties)
      VALUES(gen_random_uuid(),'report_viewed',now(),'lost_found',$1,$2,'{}'::jsonb)`,
        [req.actor!.id, id],
      );
      return { report: rows[0] };
    },
  );
  app.post(
    "/api/v1/lost-found/reports/:id/contact-reveal",
    {
      preHandler: requireAuth({
        verified: true,
        service: "lost_found",
        action: "contact",
      }),
    },
    async (req, reply) => {
      const { id } = req.params as any;
      const { rows } = await query<any>(
        `SELECT contact_phone_private,contact_telegram_private,owner_user_id FROM lost_found_reports WHERE id=$1 AND status='active'`,
        [id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Contact information is not available.",
          },
        });
      if (rows[0].owner_user_id === req.actor!.id)
        return reply.code(400).send({
          error: { code: "OWN_CONTACT", message: "This is your report." },
        });
      const ownerRestriction = await query<any>(
        "SELECT 1 FROM account_restrictions WHERE user_id=$1 AND restriction_code='hide_own_contact' AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at>now())",
        [rows[0].owner_user_id],
      );
      if (ownerRestriction.rowCount)
        return reply.code(404).send({
          error: {
            code: "CONTACT_UNAVAILABLE",
            message: "Contact information is not available.",
          },
        });
      await query(
        `INSERT INTO analytics_events(event_id,event_name,occurred_at,source_service,actor_ref,target_ref,event_properties)
      VALUES(gen_random_uuid(),'contact_revealed',now(),'lost_found',$1,$2,'{}'::jsonb)`,
        [req.actor!.id, id],
      );
      return {
        contact: {
          phone: rows[0].contact_phone_private,
          telegram: rows[0].contact_telegram_private,
        },
        warning:
          "This contact detail is shared by the student. Use it respectfully; ownership is confirmed privately.",
      };
    },
  );
  app.delete(
    "/api/v1/lost-found/reports/:id",
    { preHandler: requireAuth({ verified: true }) },
    async (req, reply) => {
      const { id } = req.params as any;
      const { rows } = await query<any>(
        `UPDATE lost_found_reports SET status='user_deleted',updated_at=now() WHERE id=$1 AND owner_user_id=$2 AND status='active' RETURNING id`,
        [id, req.actor!.id],
      );
      if (!rows[0])
        return reply
          .code(404)
          .send({ error: { code: "NOT_FOUND", message: "Report not found." } });
      await query(
        "UPDATE media_assets SET status='hidden',purge_after_at=now()+interval '30 days' WHERE parent_type='lost_found_report' AND parent_id=$1",
        [id],
      );
      return { message: "Report removed from discovery." };
    },
  );
  app.get("/api/v1/me/reports", { preHandler: requireAuth() }, async (req) => {
    const { rows } = await query<any>(
      `SELECT id,report_type,item_name,status,event_date,expires_at,created_at FROM lost_found_reports WHERE owner_user_id=$1 ORDER BY created_at DESC`,
      [req.actor!.id],
    );
    return { reports: rows };
  });
  app.get(
    "/api/v1/lost-found/matches",
    {
      preHandler: requireAuth({
        verified: true,
        service: "lost_found",
        action: "view",
      }),
    },
    async (req) => {
      const { rows } = await query<any>(
        `SELECT m.id,m.score,m.created_at,l.id AS lost_report_id,l.item_name AS lost_item,f.id AS found_report_id,f.item_name AS found_item,
      l.owner_user_id AS lost_owner,f.owner_user_id AS found_owner
      FROM match_suggestions m JOIN lost_found_reports l ON l.id=m.lost_report_id JOIN lost_found_reports f ON f.id=m.found_report_id
      WHERE (l.owner_user_id=$1 OR f.owner_user_id=$1) AND l.status='active' AND f.status='active' ORDER BY m.score DESC,m.created_at DESC LIMIT 50`,
        [req.actor!.id],
      );
      return {
        disclaimer: "Suggested possible match only—does not prove ownership.",
        matches: rows,
      };
    },
  );
  app.get(
    "/api/v1/admin/lost-found/reports",
    { preHandler: requireAuth({ permission: "reports.review" }) },
    async () => {
      const { rows } = await query<any>(
        `SELECT id,owner_user_id,report_type,item_name,status,created_at,expires_at FROM lost_found_reports ORDER BY created_at DESC LIMIT 100`,
      );
      return { reports: rows };
    },
  );
  app.post(
    "/api/v1/admin/content/lost-found/:id/remove",
    { preHandler: requireAuth({ permission: "content.remove" }) },
    async (req, reply) => {
      const { id } = req.params as any;
      const { reasonCode } = req.body as any;
      if (!reasonCode)
        return reply.code(400).send({
          error: {
            code: "REASON_REQUIRED",
            message: "Select a moderation reason.",
          },
        });
      const { rows } = await query<any>(
        `UPDATE lost_found_reports SET status='removed_by_moderation',updated_at=now() WHERE id=$1 AND status='active' RETURNING id,owner_user_id`,
        [id],
      );
      if (!rows[0])
        return reply
          .code(404)
          .send({ error: { code: "NOT_FOUND", message: "Report not found." } });
      await query(
        "UPDATE media_assets SET status='hidden',purge_after_at=now()+interval '30 days' WHERE parent_type='lost_found_report' AND parent_id=$1",
        [id],
      );
      await query(
        "UPDATE abuse_reports SET status='resolved_action',reviewer_id=$1,resolution_reason_code=$2,resolved_at=now() WHERE target_type='lf_report' AND target_id=$3 AND status IN ('open','under_review')",
        [req.actor!.id, reasonCode, id],
      );
      await query(
        `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('moderation.content_removed',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
        [
          `content-removed:lost_found:${id}`,
          JSON.stringify({
            userId: rows[0].owner_user_id,
            contentId: id,
            reasonCode,
          }),
        ],
      );
      await audit(
        req.actor!.id,
        "content.removed",
        "lost_found_report",
        id,
        "lost_found",
        reasonCode,
      );
      return { message: "Report removed from discovery." };
    },
  );
}

async function refreshMatches(newId: string, type: ReportType) {
  const current = await query<any>(
    `SELECT id,category_id,item_name,description,campus_id,event_date,report_type FROM lost_found_reports WHERE id=$1`,
    [newId],
  );
  if (!current.rows[0]) return;
  const c = current.rows[0];
  const opposite = type === "lost" ? "found" : "lost";
  const { rows } = await query<any>(
    `SELECT id,category_id,item_name,description,campus_id,event_date,report_type FROM lost_found_reports
    WHERE report_type=$1 AND status='active' AND category_id=$2 AND id<>$3 AND expires_at>now() ORDER BY created_at DESC LIMIT 500`,
    [opposite, c.category_id, newId],
  );
  let count = 0;
  for (const item of rows) {
    const lost = type === "lost" ? c : item;
    const found = type === "found" ? c : item;
    const score = matchScore(
      {
        categoryId: lost.category_id,
        name: lost.item_name,
        description: lost.description,
        campusId: lost.campus_id,
        date: String(lost.event_date),
      },
      {
        categoryId: found.category_id,
        name: found.item_name,
        description: found.description,
        campusId: found.campus_id,
        date: String(found.event_date),
      },
    );
    if (score < 10) continue;
    const insert = await query(
      `INSERT INTO match_suggestions(lost_report_id,found_report_id,score) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`,
      [lost.id, found.id, score],
    );
    if (insert.rowCount) {
      await query(
        `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('lost_found.match_suggested',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
        [
          `match:${lost.id}:${found.id}`,
          JSON.stringify({
            lostReportId: lost.id,
            foundReportId: found.id,
            score,
            disclaimer:
              "Suggested possible match only—does not prove ownership.",
          }),
        ],
      );
      count++;
      if (count >= 5) break;
    }
  }
}
