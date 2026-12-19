import type { FastifyInstance } from "fastify";
import { query, transaction } from "../db.js";
import { requireAuth } from "../auth.js";
import {
  listingExpiration,
  validateListing,
  type ListingType,
} from "../policy.js";
import { audit } from "../audit.js";

const types: ListingType[] = [
  "for_sale",
  "wanted_buy",
  "for_borrow",
  "wanted_borrow",
];

export function registerMarketplaceRoutes(app: FastifyInstance) {
  app.get(
    "/api/v1/marketplace/listings",
    {
      preHandler: requireAuth({
        verified: true,
        service: "marketplace",
        action: "view",
      }),
    },
    async (req) => {
      const q = req.query as any;
      const values: any[] = [];
      const where = [
        "l.status IN ('active','unavailable')",
        "c.module='marketplace'",
      ];
      if (q.type && types.includes(q.type)) {
        values.push(q.type);
        where.push(`l.listing_type=$${values.length}`);
      }
      if (q.category) {
        values.push(q.category);
        where.push(`l.category_id=$${values.length}`);
      }
      if (q.campus) {
        values.push(q.campus);
        where.push(`l.campus_id=$${values.length}`);
      }
      if (q.available === "true") where.push("l.status='active'");
      if (q.q) {
        values.push(`%${String(q.q).slice(0, 80)}%`);
        where.push(
          `(l.title ILIKE $${values.length} OR l.description ILIKE $${values.length})`,
        );
      }
      const limit = Math.min(Math.max(Number(q.limit) || 20, 1), 50);
      values.push(limit);
      const { rows } = await query<any>(
        `SELECT l.id,l.owner_user_id,l.listing_type,l.title,l.description,l.price_etb,l.borrow_days_max,l.status,l.expires_at,l.created_at,
      c.id AS category_id,c.name AS category,ca.name AS campus,u.username_display AS owner_username,
      (p.verification_status='verified') AS owner_verified,p.avatar_media_id AS owner_avatar_id,
      (SELECT ma.id FROM listing_media lm JOIN media_assets ma ON ma.id=lm.media_id WHERE lm.listing_id=l.id ORDER BY lm.sort_order LIMIT 1) AS image_id
      FROM marketplace_listings l JOIN categories c ON c.id=l.category_id JOIN campuses ca ON ca.id=l.campus_id
      JOIN users u ON u.id=l.owner_user_id LEFT JOIN student_profiles p ON p.user_id=u.id WHERE ${where.join(" AND ")} ORDER BY l.created_at DESC LIMIT $${values.length}`,
        values,
      );
      return { listings: rows };
    },
  );

  app.post(
    "/api/v1/marketplace/listings",
    {
      preHandler: requireAuth({
        verified: true,
        service: "marketplace",
        action: "publish",
      }),
    },
    async (req, reply) => {
      const b = req.body as any;
      const listingType = String(b?.listingType ?? "") as ListingType;
      if (!types.includes(listingType))
        return reply.code(400).send({
          error: {
            code: "INVALID_LISTING_TYPE",
            message: "Choose a supported listing type.",
          },
        });
      const images = Array.isArray(b.mediaIds) ? b.mediaIds : [];
      const phone = String(b.phone ?? "").trim() || null;
      const telegram = String(b.telegram ?? "").trim() || null;
      const errors = validateListing({
        listingType,
        price: Number(b.price),
        borrowDays: b.borrowDays == null ? null : Number(b.borrowDays),
        images: images.length,
        description: String(b.description ?? ""),
        phone,
        telegram,
      });
      if (errors.length)
        return reply.code(400).send({
          error: {
            code: "INVALID_LISTING",
            message: errors[0],
            fields: errors,
          },
        });
      const title = String(b.title ?? "").trim();
      if (title.length < 2 || title.length > 120)
        return reply.code(400).send({
          error: {
            code: "INVALID_TITLE",
            message: "Title must be 2 to 120 characters.",
          },
        });
      const profile = await query<any>(
        `SELECT campus_id FROM student_profiles WHERE user_id=$1 AND verification_status='verified'`,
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
        "SELECT id FROM categories WHERE id=$1 AND module='marketplace' AND is_active=true",
        [b.categoryId],
      );
      if (!category.rowCount)
        return reply.code(400).send({
          error: {
            code: "INVALID_CATEGORY",
            message: "Choose an active Marketplace category.",
          },
        });
      if (images.length) {
        const media = await query<any>(
          `SELECT id FROM media_assets WHERE id=ANY($1::uuid[]) AND owner_user_id=$2 AND tier='tier2_student' AND status='staged'`,
          [images, req.actor!.id],
        );
        if (media.rowCount !== images.length)
          return reply.code(400).send({
            error: {
              code: "INVALID_MEDIA",
              message: "One or more images are unavailable.",
            },
          });
      }
      const expiry = listingExpiration();
      const listing = await transaction(async (c) => {
        const { rows } = await c.query<any>(
          `INSERT INTO marketplace_listings(owner_user_id,campus_id,category_id,listing_type,title,description,price_etb,borrow_days_max,contact_phone_private,contact_telegram_private,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [
            req.actor!.id,
            profile.rows[0].campus_id,
            b.categoryId,
            listingType,
            title,
            String(b.description).trim(),
            Number(b.price),
            b.borrowDays ?? null,
            phone,
            telegram,
            expiry,
          ],
        );
        for (let i = 0; i < images.length; i++) {
          await c.query(
            "INSERT INTO listing_media(listing_id,media_id,sort_order) VALUES($1,$2,$3)",
            [rows[0].id, images[i], i],
          );
          await c.query(
            "UPDATE media_assets SET status='attached',parent_type='marketplace_listing',parent_id=$1 WHERE id=$2",
            [rows[0].id, images[i]],
          );
        }
        await c.query(
          `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('marketplace.listing_published',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
          [
            `listing-published:${rows[0].id}`,
            JSON.stringify({ listingId: rows[0].id, actorRef: req.actor!.id }),
          ],
        );
        return rows[0];
      });
      return reply.code(201).send({
        listing: { id: listing.id, status: "active", expiresAt: expiry },
      });
    },
  );

  app.get(
    "/api/v1/marketplace/listings/:id",
    {
      preHandler: requireAuth({
        verified: true,
        service: "marketplace",
        action: "view",
      }),
    },
    async (req, reply) => {
      const { id } = req.params as any;
      const { rows } = await query<any>(
        `SELECT l.id,l.owner_user_id,l.listing_type,l.title,l.description,l.price_etb,l.borrow_days_max,l.status,l.expires_at,l.created_at,
      c.name AS category,ca.name AS campus,u.username_display AS owner_username,
      (p.verification_status='verified') AS owner_verified,p.avatar_media_id AS owner_avatar_id,
      COALESCE(json_agg(json_build_object('id',ma.id,'mimeType',ma.mime_type) ORDER BY lm.sort_order) FILTER (WHERE ma.id IS NOT NULL),'[]') AS media
      FROM marketplace_listings l JOIN categories c ON c.id=l.category_id JOIN campuses ca ON ca.id=l.campus_id JOIN users u ON u.id=l.owner_user_id
      LEFT JOIN student_profiles p ON p.user_id=u.id
      LEFT JOIN listing_media lm ON lm.listing_id=l.id LEFT JOIN media_assets ma ON ma.id=lm.media_id AND ma.status='attached'
      WHERE l.id=$1 AND l.status IN ('active','unavailable') GROUP BY l.id,c.name,ca.name,u.username_display,p.verification_status,p.avatar_media_id`,
        [id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Listing not found." },
        });
      await query(
        `INSERT INTO analytics_events(event_id,event_name,occurred_at,source_service,actor_ref,target_ref,event_properties)
      VALUES(gen_random_uuid(),'listing_viewed',now(),'marketplace',$1,$2,'{}'::jsonb) ON CONFLICT DO NOTHING`,
        [req.actor!.id, id],
      );
      return { listing: rows[0] };
    },
  );
  app.post(
    "/api/v1/marketplace/listings/:id/contact-reveal",
    {
      preHandler: requireAuth({
        verified: true,
        service: "marketplace",
        action: "contact",
      }),
    },
    async (req, reply) => {
      const { id } = req.params as any;
      const { rows } = await query<any>(
        `SELECT contact_phone_private,contact_telegram_private,status,owner_user_id FROM marketplace_listings WHERE id=$1`,
        [id],
      );
      if (!rows[0] || !["active", "unavailable"].includes(rows[0].status))
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Contact information is not available.",
          },
        });
      if (rows[0].owner_user_id === req.actor!.id)
        return reply.code(400).send({
          error: { code: "OWN_CONTACT", message: "This is your listing." },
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
      VALUES(gen_random_uuid(),'contact_revealed',now(),'marketplace',$1,$2,'{}'::jsonb)`,
        [req.actor!.id, id],
      );
      return {
        contact: {
          phone: rows[0].contact_phone_private,
          telegram: rows[0].contact_telegram_private,
        },
        warning:
          "This contact detail is shared by the student. Use it respectfully; communication happens outside Campus Share.",
      };
    },
  );
  app.patch(
    "/api/v1/marketplace/listings/:id/status",
    { preHandler: requireAuth({ verified: true }) },
    async (req, reply) => {
      const { id } = req.params as any;
      const { status } = req.body as any;
      if (!["active", "unavailable"].includes(status))
        return reply.code(400).send({
          error: {
            code: "INVALID_STATUS",
            message: "Choose Available or Unavailable.",
          },
        });
      const { rows } = await query<any>(
        "UPDATE marketplace_listings SET status=$1,updated_at=now() WHERE id=$2 AND owner_user_id=$3 AND status IN ('active','unavailable') RETURNING id,status",
        [status, id, req.actor!.id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Listing not found." },
        });
      return { listing: rows[0] };
    },
  );
  app.delete(
    "/api/v1/marketplace/listings/:id",
    { preHandler: requireAuth({ verified: true }) },
    async (req, reply) => {
      const { id } = req.params as any;
      const { rows } = await query<any>(
        `UPDATE marketplace_listings SET status='user_deleted',updated_at=now() WHERE id=$1 AND owner_user_id=$2 AND status IN ('active','unavailable') RETURNING id`,
        [id, req.actor!.id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Listing not found." },
        });
      await query(
        "UPDATE media_assets SET status='hidden',purge_after_at=now()+interval '30 days' WHERE parent_type='marketplace_listing' AND parent_id=$1",
        [id],
      );
      await query(
        `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('marketplace.listing_deleted',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
        [`listing-deleted:${id}`, JSON.stringify({ listingId: id })],
      );
      return { message: "Listing removed from discovery." };
    },
  );
  app.get("/api/v1/me/listings", { preHandler: requireAuth() }, async (req) => {
    const { rows } = await query<any>(
      `SELECT id,listing_type,title,price_etb,status,expires_at,created_at FROM marketplace_listings WHERE owner_user_id=$1 ORDER BY created_at DESC`,
      [req.actor!.id],
    );
    return { listings: rows };
  });
  app.get(
    "/api/v1/admin/marketplace/listings",
    { preHandler: requireAuth({ permission: "reports.review" }) },
    async (req) => {
      const { rows } = await query<any>(
        `SELECT id,owner_user_id,listing_type,title,status,created_at,expires_at FROM marketplace_listings ORDER BY created_at DESC LIMIT 100`,
      );
      return { listings: rows };
    },
  );
  app.post(
    "/api/v1/admin/content/listing/:id/remove",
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
        `UPDATE marketplace_listings SET status='removed_by_moderation',updated_at=now() WHERE id=$1 AND status IN ('active','unavailable') RETURNING id,owner_user_id`,
        [id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Listing not found." },
        });
      await query(
        "UPDATE media_assets SET status='hidden',purge_after_at=now()+interval '30 days' WHERE parent_type='marketplace_listing' AND parent_id=$1",
        [id],
      );
      await query(
        "UPDATE abuse_reports SET status='resolved_action',reviewer_id=$1,resolution_reason_code=$2,resolved_at=now() WHERE target_type='listing' AND target_id=$3 AND status IN ('open','under_review')",
        [req.actor!.id, reasonCode, id],
      );
      await query(
        `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('moderation.content_removed',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
        [
          `content-removed:listing:${id}`,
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
        "listing",
        id,
        "marketplace",
        reasonCode,
      );
      return { message: "Listing removed from discovery." };
    },
  );
}
