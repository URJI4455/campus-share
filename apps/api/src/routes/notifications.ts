import type { FastifyInstance } from "fastify";
import { query } from "../db.js";
import { requireAuth } from "../auth.js";

export function registerNotificationRoutes(app: FastifyInstance) {
  app.get(
    "/api/v1/me/notifications",
    { preHandler: requireAuth() },
    async (req) => {
      const { rows } = await query<any>(
        `SELECT id,template_id,category,title,body,action_url,read_at,created_at,expires_at
      FROM notifications WHERE user_id=$1 AND expires_at>now() ORDER BY created_at DESC LIMIT 100`,
        [req.actor!.id],
      );
      return { notifications: rows };
    },
  );
  app.post(
    "/api/v1/me/notifications/:id/read",
    { preHandler: requireAuth() },
    async (req, reply) => {
      const { id } = req.params as any;
      const { rows } = await query<any>(
        "UPDATE notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id,read_at",
        [id, req.actor!.id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Notification not found." },
        });
      return { notification: rows[0] };
    },
  );
  app.get(
    "/api/v1/me/notification-preferences",
    { preHandler: requireAuth() },
    async (req) => {
      const { rows } = await query<any>(
        "SELECT email_lf_matches,email_expirations FROM notification_preferences WHERE user_id=$1",
        [req.actor!.id],
      );
      return {
        preferences: rows[0] ?? {
          email_lf_matches: true,
          email_expirations: false,
        },
      };
    },
  );
  app.patch(
    "/api/v1/me/notification-preferences",
    { preHandler: requireAuth() },
    async (req) => {
      const b = req.body as any;
      const current = await query<any>(
        "SELECT email_lf_matches,email_expirations FROM notification_preferences WHERE user_id=$1",
        [req.actor!.id],
      );
      const lfMatches =
        b.emailLfMatches === undefined
          ? Boolean(current.rows[0]?.email_lf_matches ?? true)
          : Boolean(b.emailLfMatches);
      const expirations =
        b.emailExpirations === undefined
          ? Boolean(current.rows[0]?.email_expirations ?? false)
          : Boolean(b.emailExpirations);
      const { rows } = await query<any>(
        `INSERT INTO notification_preferences(user_id,email_lf_matches,email_expirations) VALUES($1,$2,$3)
      ON CONFLICT(user_id) DO UPDATE SET email_lf_matches=EXCLUDED.email_lf_matches,email_expirations=EXCLUDED.email_expirations
      RETURNING email_lf_matches,email_expirations`,
        [req.actor!.id, lfMatches, expirations],
      );
      return { preferences: rows[0] };
    },
  );
}
