import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { query } from "../db.js";
import { requireAuth } from "../auth.js";
import { putObject, getObject, deleteObject } from "../storage.js";
import { audit } from "../audit.js";

const MAX = 5 * 1024 * 1024;
export function registerMediaRoutes(app: FastifyInstance) {
  app.post(
    "/api/v1/media/uploads",
    { preHandler: requireAuth() },
    async (req, reply) => {
      const part = await req.file({ limits: { fileSize: MAX } });
      if (!part)
        return reply.code(400).send({
          error: {
            code: "FILE_REQUIRED",
            message: "Choose an image to upload.",
          },
        });
      const context = String(
        (part.fields.context as any)?.value ?? "student_media",
      );
      const tier =
        context === "verification_id_front" ||
        context === "verification_id_back"
          ? "tier1_evidence"
          : "tier2_student";
      const input = await part.toBuffer();
      if (input.byteLength > MAX)
        return reply.code(413).send({
          error: {
            code: "FILE_TOO_LARGE",
            message: "Images must be 5 MB or smaller.",
          },
        });
      let metadata: sharp.Metadata;
      try {
        metadata = await sharp(input, {
          limitInputPixels: 40_000_000,
        }).metadata();
      } catch {
        return reply.code(400).send({
          error: {
            code: "INVALID_IMAGE",
            message: "Upload a valid JPEG, PNG, or WebP image.",
          },
        });
      }
      if (
        !["jpeg", "png", "webp"].includes(metadata.format ?? "") ||
        !metadata.width ||
        !metadata.height
      )
        return reply.code(400).send({
          error: {
            code: "INVALID_IMAGE",
            message: "Upload a JPEG, PNG, or WebP image.",
          },
        });
      if (
        metadata.width < 150 ||
        metadata.height < 100 ||
        metadata.width > 12000 ||
        metadata.height > 12000
      )
        return reply.code(400).send({
          error: {
            code: "INVALID_DIMENSIONS",
            message: "Image dimensions are outside the supported range.",
          },
        });
      const output = await sharp(input, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize({
          width: 2400,
          height: 2000,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 92, effort: 4 })
        .toBuffer();
      const id = randomUUID();
      const key = `${tier}/${id}.webp`;
      await putObject(key, output, "image/webp");
      try {
        await query(
          `INSERT INTO media_assets(id,owner_user_id,context,tier,storage_key,mime_type,byte_size,status,staged_expires_at)
        VALUES($1,$2,$3,$4,$5,'image/webp',$6,'staged',now()+interval '24 hours')`,
          [id, req.actor!.id, context, tier, key, output.byteLength],
        );
      } catch (e) {
        await deleteObject(key);
        throw e;
      }
      return reply.code(201).send({
        media: {
          id,
          mimeType: "image/webp",
          byteSize: output.byteLength,
          status: "staged",
        },
      });
    },
  );
  app.get(
    "/api/v1/media/:id",
    { preHandler: requireAuth() },
    async (req, reply) => {
      const { id } = req.params as any;
      const { rows } = await query<any>(
        `SELECT * FROM media_assets WHERE id=$1 AND status='attached'`,
        [id],
      );
      const media = rows[0];
      if (!media)
        return reply
          .code(404)
          .send({ error: { code: "NOT_FOUND", message: "Image not found." } });
      if (media.tier === "tier1_evidence") {
        const access = await query<any>(
          `SELECT 1 FROM admin_role_assignments a JOIN admin_roles r ON r.id=a.role_id
        JOIN admin_role_permissions rp ON rp.role_id=r.id JOIN admin_permissions p ON p.id=rp.permission_id
        JOIN user_sessions s ON s.id=$2 AND s.user_id=a.user_id
        WHERE a.user_id=$1 AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>now())
          AND r.name='Founder' AND p.permission_key='evidence.view' AND s.mfa_verified=true`,
          [req.actor!.id, req.sessionId],
        );
        if (!access.rowCount)
          return reply.code(403).send({
            error: {
              code: "FORBIDDEN",
              message:
                "Founder MFA and evidence permission are required to access private verification evidence.",
            },
          });
        await query(
          "INSERT INTO media_access_audit(media_id,actor_user_id,action) VALUES($1,$2,'view')",
          [id, req.actor!.id],
        );
        await audit(
          req.actor!.id,
          "evidence.view",
          "media",
          id,
          "verification",
        );
      } else {
        if (req.actor!.verificationStatus !== "verified")
          return reply.code(403).send({
            error: {
              code: "VERIFICATION_REQUIRED",
              message: "Verified student access is required.",
            },
          });
        if (media.status !== "attached")
          return reply.code(404).send({
            error: { code: "NOT_FOUND", message: "Image is not available." },
          });
        if (media.parent_type === "marketplace_listing") {
          const p = await query(
            "SELECT 1 FROM marketplace_listings WHERE id=$1 AND status IN ('active','unavailable')",
            [media.parent_id],
          );
          if (!p.rowCount)
            return reply.code(404).send({
              error: {
                code: "NOT_FOUND",
                message: "Image is not available.",
              },
            });
        }
        if (media.parent_type === "lost_found_report") {
          const p = await query(
            "SELECT 1 FROM lost_found_reports WHERE id=$1 AND status='active'",
            [media.parent_id],
          );
          if (!p.rowCount)
            return reply.code(404).send({
              error: {
                code: "NOT_FOUND",
                message: "Image is not available.",
              },
            });
        }
        if (media.parent_type === "student_profile") {
          const p = await query(
            `SELECT 1 FROM student_profiles p JOIN users u ON u.id=p.user_id
             WHERE p.user_id=$1 AND p.avatar_media_id=$2 AND u.status='active'
               AND p.verification_status='verified' AND NOT EXISTS(
                 SELECT 1 FROM account_restrictions r WHERE r.user_id=u.id AND r.restriction_code='hide_public_profile'
                   AND r.lifted_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>now()))`,
            [media.parent_id, id],
          );
          if (!p.rowCount)
            return reply.code(404).send({
              error: {
                code: "NOT_FOUND",
                message: "Image is not available.",
              },
            });
        }
      }
      const image = await getObject(media.storage_key);
      reply
        .header("Cache-Control", "private, no-store")
        .header("Content-Type", "image/webp")
        .header("X-Content-Type-Options", "nosniff");
      return reply.send(image);
    },
  );
}
