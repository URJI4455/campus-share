import type {
  FastifyReply,
  FastifyRequest,
  preHandlerHookHandler,
} from "fastify";
import bcrypt from "bcryptjs";
import { createHmac } from "node:crypto";
import { query } from "./db.js";
import {
  opaqueToken,
  tokenHash,
  normalizeEmail,
  normalizeUsername,
  safeEqual,
  encryptSecret,
  decryptSecret,
  newTotpSecret,
  verifyTotp,
  totpUri,
} from "./security.js";

const COOKIE = "cs_session";

export async function authenticate(req: FastifyRequest, reply: FastifyReply) {
  const raw = req.cookies[COOKIE];
  if (!raw)
    return reply.code(401).send({
      error: { code: "AUTH_REQUIRED", message: "Sign in to continue." },
    });
  const { rows } = await query<any>(
    `SELECT s.id AS session_id,s.csrf_token_hash,s.mfa_verified,u.id,u.email,u.username_display,
      u.status,u.email_verified_at,p.verification_status
    FROM user_sessions s JOIN users u ON u.id=s.user_id LEFT JOIN student_profiles p ON p.user_id=u.id
    WHERE s.refresh_token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()
      AND s.last_active_at>now()-interval '14 days' AND u.status='active'`,
    [tokenHash(raw)],
  );
  const row = rows[0];
  if (!row) {
    reply.clearCookie(COOKIE, { path: "/" });
    return reply.code(401).send({
      error: {
        code: "SESSION_EXPIRED",
        message: "Your session expired. Sign in again.",
      },
    });
  }
  req.actor = {
    id: row.id,
    email: row.email,
    username: row.username_display,
    verificationStatus: row.verification_status ?? "unverified",
  };
  req.sessionId = row.session_id;
  req.csrf = row.csrf_token_hash;
  req.mfaVerified = Boolean(row.mfa_verified);
  await query("UPDATE user_sessions SET last_active_at=now() WHERE id=$1", [
    row.session_id,
  ]);
}

export function requireAuth(
  options: {
    verified?: boolean;
    permission?: string;
    service?: "marketplace" | "lost_found";
    action?: "view" | "publish" | "manage" | "contact";
    allowLoginRestricted?: boolean;
    allowBeforeMfa?: boolean;
  } = {},
): preHandlerHookHandler {
  return async (req, reply) => {
    await authenticate(req, reply);
    if (reply.sent || !req.actor) return;
    if (options.verified && req.actor.verificationStatus !== "verified") {
      return reply.code(403).send({
        error: {
          code: "VERIFICATION_REQUIRED",
          message: "Student verification is required for this service.",
        },
      });
    }
    const restrictions = await query<any>(
      `SELECT scope,restriction_code FROM account_restrictions
      WHERE user_id=$1 AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at>now())`,
      [req.actor.id],
    );
    const scopes = restrictions.rows.map((r: any) => r.scope);
    if (scopes.includes("login") && !options.allowLoginRestricted)
      return reply.code(403).send({
        error: {
          code: "LOGIN_RESTRICTED",
          message: "This account is restricted from signing in.",
        },
      });
    if (options.verified && scopes.includes("platform"))
      return reply.code(403).send({
        error: {
          code: "SERVICE_RESTRICTED",
          message: "This account cannot access student services.",
        },
      });
    if (options.service) {
      const codes = restrictions.rows.map((r: any) =>
        String(r.restriction_code),
      );
      if (codes.includes(`block_${options.service}_access`))
        return reply.code(403).send({
          error: {
            code: "SERVICE_RESTRICTED",
            message: "This account cannot access this service.",
          },
        });
      if (
        options.action === "publish" &&
        codes.includes(`block_${options.service}_publish`)
      )
        return reply.code(403).send({
          error: {
            code: "PUBLISH_RESTRICTED",
            message: "This account cannot publish to this service.",
          },
        });
      if (options.action === "contact" && codes.includes("block_contact_view"))
        return reply.code(403).send({
          error: {
            code: "CONTACT_RESTRICTED",
            message:
              "This account cannot view other students’ contact details.",
          },
        });
    }
    if (options.permission) {
      const role = await query<any>(
        `SELECT r.name,p.permission_key FROM admin_role_assignments a
        JOIN admin_roles r ON r.id=a.role_id JOIN admin_role_permissions rp ON rp.role_id=r.id
        JOIN admin_permissions p ON p.id=rp.permission_id
        WHERE a.user_id=$1 AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>now())`,
        [req.actor.id],
      );
      const permissions = role.rows.map((r: any) => r.permission_key);
      if (!permissions.includes(options.permission))
        return reply.code(403).send({
          error: {
            code: "FORBIDDEN",
            message: "You do not have permission to perform this action.",
          },
        });
      req.actor.role = role.rows[0]?.name;
    }
    const admin = await query<any>(
      `SELECT u.mfa_enabled FROM users u WHERE u.id=$1 AND EXISTS(
      SELECT 1 FROM admin_role_assignments a WHERE a.user_id=u.id AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>now()))`,
      [req.actor.id],
    );
    if (!options.allowBeforeMfa && admin.rows[0] && !admin.rows[0].mfa_enabled)
      return reply.code(403).send({
        error: {
          code: "MFA_SETUP_REQUIRED",
          message:
            "Set up an authenticator app before using administrator features.",
        },
      });
    if (!options.allowBeforeMfa && admin.rows[0] && !req.mfaVerified)
      return reply.code(403).send({
        error: {
          code: "MFA_REQUIRED",
          message: "Enter your authenticator code to continue.",
        },
      });
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const csrf = req.headers["x-csrf-token"];
      if (
        typeof csrf !== "string" ||
        !safeEqual(tokenHash(csrf), req.csrf ?? "")
      ) {
        return reply.code(403).send({
          error: {
            code: "CSRF_INVALID",
            message: "Refresh the page and try again.",
          },
        });
      }
    }
  };
}

export function requireFounder(permission: string): preHandlerHookHandler {
  return async function (req, reply) {
    await requireAuth({ permission }).call(this, req, reply, () => {});
    if (reply.sent || !req.actor) return;
    const { rows } = await query<any>(
      `SELECT 1 FROM admin_role_assignments a JOIN admin_roles r ON r.id=a.role_id
      WHERE a.user_id=$1 AND r.name='Founder' AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>now())`,
      [req.actor.id],
    );
    if (!rows.length)
      return reply.code(403).send({
        error: {
          code: "FOUNDER_AUTHORITY_REQUIRED",
          message: "This decision is reserved for the Founder.",
        },
      });
  };
}

export function registerAuthRoutes(app: import("fastify").FastifyInstance) {
  app.post(
    "/api/v1/auth/register",
    { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const body = req.body as any;
      const email = normalizeEmail(String(body?.email ?? ""));
      const username = normalizeUsername(String(body?.username ?? ""));
      const password = String(body?.password ?? "");
      if (!/^\S+@\S+\.\S+$/.test(email))
        return reply.code(400).send({
          error: {
            code: "INVALID_EMAIL",
            message: "Enter a valid email address.",
          },
        });
      if (!/^[a-z0-9_]{3,20}$/.test(username))
        return reply.code(400).send({
          error: {
            code: "INVALID_USERNAME",
            message: "Username must be 3–20 letters, numbers, or underscores.",
          },
        });
      if (password.length < 8)
        return reply.code(400).send({
          error: {
            code: "WEAK_PASSWORD",
            message: "Password must be at least 8 characters.",
          },
        });
      if (/^(password|12345678|qwerty123|letmein)/i.test(password))
        return reply.code(400).send({
          error: {
            code: "COMMON_PASSWORD",
            message: "Choose a less common password.",
          },
        });
      const existing = await query<any>(
        "SELECT id FROM users WHERE email_canonical=$1 OR username_canonical=$2",
        [email, username],
      );
      if (existing.rowCount)
        return reply.code(409).send({
          error: {
            code: "ACCOUNT_EXISTS",
            message: "That email or username is already in use.",
          },
        });
      const reserved = await query<any>(
        "SELECT 1 FROM reserved_usernames WHERE username_canonical=$1 AND (released_at IS NULL OR released_at>now())",
        [username],
      );
      if (reserved.rowCount)
        return reply.code(409).send({
          error: {
            code: "USERNAME_RESERVED",
            message: "That username is not available.",
          },
        });
      const hash = await bcrypt.hash(password, 12);
      const { rows } = await query<any>(
        `INSERT INTO users(email,email_canonical,username_canonical,username_display,password_hash)
      VALUES($1,$1,$2,$3,$4) RETURNING id`,
        [email, username, String(body.username).trim(), hash],
      );
      const userId = rows[0].id;
      await query("INSERT INTO student_profiles(user_id) VALUES($1)", [userId]);
      await query("INSERT INTO notification_preferences(user_id) VALUES($1)", [
        userId,
      ]);
      const rawToken = opaqueToken();
      await query(
        `INSERT INTO auth_tokens(user_id,purpose,token_hash,expires_at) VALUES($1,'email_verify',$2,now()+interval '24 hours')`,
        [userId, tokenHash(rawToken)],
      );
      const link = `${process.env.WEB_ORIGIN ?? "http://localhost:5173"}/?verify=${encodeURIComponent(rawToken)}`;
      const handoff = await query<any>(
        `INSERT INTO secret_handoffs(user_id,encrypted_secret,expires_at) VALUES($1,$2,now()+interval '10 minutes') RETURNING id`,
        [userId, encryptSecret(rawToken)],
      );
      await query(
        `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('auth.email_verification_requested',$1,$2::jsonb)`,
        [
          `email-verify:${userId}:${Date.now()}`,
          JSON.stringify({ handoffId: handoff.rows[0].id, userId }),
        ],
      );
      return reply.code(201).send({
        message: "Account created. Check your email to verify it.",
        ...(process.env.NODE_ENV !== "production"
          ? { devVerificationUrl: link }
          : {}),
      });
    },
  );

  app.post("/api/v1/auth/email/verify", async (req, reply) => {
    const token = String((req.body as any)?.token ?? "");
    if (!token)
      return reply.code(400).send({
        error: {
          code: "TOKEN_REQUIRED",
          message: "Verification token is required.",
        },
      });
    const { rows } = await query<any>(
      `UPDATE auth_tokens SET used_at=now() WHERE token_hash=$1 AND purpose='email_verify'
      AND used_at IS NULL AND expires_at>now() RETURNING user_id`,
      [tokenHash(token)],
    );
    if (!rows[0])
      return reply.code(400).send({
        error: {
          code: "TOKEN_INVALID",
          message: "This verification link is invalid or expired.",
        },
      });
    await query(
      "UPDATE users SET email_verified_at=now(),status='active' WHERE id=$1",
      [rows[0].user_id],
    );
    return {
      message:
        "Email verified. You can now sign in and submit student verification.",
    };
  });
  app.post(
    "/api/v1/auth/email/resend",
    { config: { rateLimit: { max: 5, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const email = normalizeEmail(String((req.body as any)?.email ?? ""));
      const { rows } = await query<any>(
        `SELECT id,email,email_verified_at,status FROM users WHERE email_canonical=$1`,
        [email],
      );
      let devVerificationUrl: string | undefined;
      if (
        rows[0] &&
        rows[0].status === "pending_email" &&
        !rows[0].email_verified_at
      ) {
        const limits = await query<any>(
          `SELECT count(*)::int AS n,max(created_at) AS last FROM auth_tokens WHERE user_id=$1 AND purpose='email_verify' AND created_at>now()-interval '24 hours'`,
          [rows[0].id],
        );
        if (Number(limits.rows[0].n) >= 5)
          return reply.code(429).send({
            error: {
              code: "RESEND_LIMIT",
              message: "You have reached today’s verification email limit.",
            },
          });
        if (
          limits.rows[0].last &&
          new Date(limits.rows[0].last).getTime() > Date.now() - 60000
        )
          return reply.code(429).send({
            error: {
              code: "RESEND_COOLDOWN",
              message: "Wait one minute before requesting another email.",
            },
          });
        await query(
          "UPDATE auth_tokens SET used_at=now() WHERE user_id=$1 AND purpose='email_verify' AND used_at IS NULL",
          [rows[0].id],
        );
        const token = opaqueToken();
        const { rows: tokenRow } = await query<any>(
          `INSERT INTO auth_tokens(user_id,purpose,token_hash,expires_at) VALUES($1,'email_verify',$2,now()+interval '24 hours') RETURNING id`,
          [rows[0].id, tokenHash(token)],
        );
        const { rows: handoff } = await query<any>(
          `INSERT INTO secret_handoffs(user_id,encrypted_secret,expires_at) VALUES($1,$2,now()+interval '10 minutes') RETURNING id`,
          [rows[0].id, encryptSecret(token)],
        );
        await query(
          `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('auth.email_verification_requested',$1,$2::jsonb)`,
          [
            `email-verify:${rows[0].id}:${Date.now()}`,
            JSON.stringify({
              handoffId: handoff[0].id,
              userId: rows[0].id,
              tokenId: tokenRow[0].id,
            }),
          ],
        );
        if (process.env.NODE_ENV !== "production")
          devVerificationUrl = `${process.env.WEB_ORIGIN ?? "http://localhost:5173"}/?verify=${encodeURIComponent(token)}`;
      }
      return {
        message:
          "If the account needs email verification, a new link has been sent.",
        ...(devVerificationUrl ? { devVerificationUrl } : {}),
      };
    },
  );

  app.post("/api/v1/auth/login", async (req, reply) => {
    const body = req.body as any;
    const identifier = String(body?.identifier ?? "").trim();
    const password = String(body?.password ?? "");
    const canonical = identifier.includes("@")
      ? normalizeEmail(identifier)
      : normalizeUsername(identifier);
    const throttleHash = (value: string) =>
      createHmac("sha256", process.env.IDENTITY_HMAC_KEY!)
        .update(value)
        .digest("hex");
    const identifierHash = throttleHash(canonical);
    const ipHash = throttleHash(req.ip);
    const [pairFailures, accountFailures] = await Promise.all([
      query<any>(
        "SELECT count(*)::int AS n FROM auth_login_failures WHERE identifier_hash=$1 AND ip_hash=$2 AND failed_at>now()-interval '15 minutes'",
        [identifierHash, ipHash],
      ),
      query<any>(
        "SELECT count(*)::int AS n FROM auth_login_failures WHERE identifier_hash=$1 AND failed_at>now()-interval '1 hour'",
        [identifierHash],
      ),
    ]);
    const pairCount = Number(pairFailures.rows[0]?.n ?? 0);
    const accountCount = Number(accountFailures.rows[0]?.n ?? 0);
    if (pairCount >= 8 || accountCount >= 20) {
      const retrySeconds = pairCount >= 8 ? 900 : 3600;
      reply.header("Retry-After", String(retrySeconds));
      return reply.code(429).send({
        error: {
          code: "LOGIN_THROTTLED",
          message: "Too many sign-in attempts. Try again later.",
        },
      });
    }
    const { rows } = await query<any>(
      `SELECT id,email,username_display,password_hash,email_verified_at,status,mfa_enabled FROM users
      WHERE email_canonical=$1 OR username_canonical=$1`,
      [canonical],
    );
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      await query(
        "INSERT INTO auth_login_failures(identifier_hash,ip_hash) VALUES($1,$2)",
        [identifierHash, ipHash],
      );
      return reply.code(401).send({
        error: {
          code: "LOGIN_FAILED",
          message: "Email/username or password is incorrect.",
        },
      });
    }
    await query(
      "DELETE FROM auth_login_failures WHERE identifier_hash=$1 AND ip_hash=$2",
      [identifierHash, ipHash],
    );
    if (!user.email_verified_at || user.status !== "active")
      return reply.code(403).send({
        error: {
          code: "EMAIL_NOT_VERIFIED",
          message: "Verify your email before signing in.",
        },
      });
    const session = opaqueToken();
    const csrf = opaqueToken(24);
    const isAdmin = Boolean(
      (
        await query(
          "SELECT 1 FROM admin_role_assignments WHERE user_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())",
          [user.id],
        )
      ).rowCount,
    );
    const ua = String(req.headers["user-agent"] ?? "");
    const browser = /Edg\//.test(ua)
      ? "Edge"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Unknown";
    const os = /Windows/.test(ua)
      ? "Windows"
      : /Android/.test(ua)
        ? "Android"
        : /iPhone|iPad/.test(ua)
          ? "iOS"
          : /Mac OS/.test(ua)
            ? "macOS"
            : /Linux/.test(ua)
              ? "Linux"
              : "Unknown";
    const device = /Mobile|Android|iPhone/.test(ua) ? "mobile" : "desktop";
    await query(
      `INSERT INTO user_sessions(user_id,refresh_token_hash,csrf_token_hash,device_type,os,browser,expires_at,mfa_verified)
      VALUES($1,$2,$3,$4,$5,$6,now()+interval '90 days',$7)`,
      [
        user.id,
        tokenHash(session),
        tokenHash(csrf),
        device,
        os,
        browser,
        !isAdmin,
      ],
    );
    reply.setCookie(COOKIE, session, {
      path: "/",
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      // Render assigns separate sites under onrender.com to the web and API
      // services. Allow the credentialed cross-site API request in production.
      // Secure is required for SameSite=None and Partitioned. Partitioning lets
      // browsers send this first-party-per-web-app session when third-party
      // cookies are blocked by default.
      sameSite: process.env.NODE_ENV === "production" ? "none" : "strict",
      partitioned: process.env.NODE_ENV === "production",
      maxAge: 90 * 24 * 60 * 60,
    });
    const profile = await query<any>(
      "SELECT verification_status FROM student_profiles WHERE user_id=$1",
      [user.id],
    );
    const role = await query<any>(
      `SELECT r.name FROM admin_role_assignments a JOIN admin_roles r ON r.id=a.role_id WHERE a.user_id=$1 AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>now()) ORDER BY r.name LIMIT 1`,
      [user.id],
    );
    return {
      actor: {
        id: user.id,
        email: user.email,
        username: user.username_display,
        role: role.rows[0]?.name,
        verificationStatus:
          profile.rows[0]?.verification_status ?? "unverified",
      },
      csrfToken: csrf,
      mfaRequired: isAdmin && user.mfa_enabled,
      mfaSetupRequired: isAdmin && !user.mfa_enabled,
    };
  });

  app.get("/api/v1/auth/csrf", { preHandler: authenticate }, async (req) => {
    const raw = opaqueToken(24);
    await query("UPDATE user_sessions SET csrf_token_hash=$1 WHERE id=$2", [
      tokenHash(raw),
      req.sessionId,
    ]);
    return { csrfToken: raw };
  });
  app.post(
    "/api/v1/auth/mfa/setup",
    { preHandler: authenticate },
    async (req, reply) => {
      if (!csrfOk(req))
        return reply.code(403).send({
          error: { code: "CSRF_INVALID", message: "Refresh and try again." },
        });
      const secret = newTotpSecret();
      await query("UPDATE users SET mfa_secret_enc=$1 WHERE id=$2", [
        encryptSecret(secret),
        req.actor!.id,
      ]);
      return {
        secret,
        otpauthUrl: totpUri(secret, req.actor!.email),
        message:
          "Add this account to an authenticator app, then confirm with its six-digit code.",
      };
    },
  );
  app.post(
    "/api/v1/auth/mfa/confirm-setup",
    { preHandler: authenticate },
    async (req, reply) => {
      if (!csrfOk(req))
        return reply.code(403).send({
          error: { code: "CSRF_INVALID", message: "Refresh and try again." },
        });
      const { code } = req.body as any;
      const { rows } = await query<any>(
        "SELECT mfa_secret_enc FROM users WHERE id=$1",
        [req.actor!.id],
      );
      if (
        !rows[0]?.mfa_secret_enc ||
        !verifyTotp(decryptSecret(rows[0].mfa_secret_enc), String(code ?? ""))
      )
        return reply.code(400).send({
          error: {
            code: "MFA_CODE_INVALID",
            message: "Authenticator code is invalid.",
          },
        });
      await query("UPDATE users SET mfa_enabled=true WHERE id=$1", [
        req.actor!.id,
      ]);
      await query("UPDATE user_sessions SET mfa_verified=true WHERE id=$1", [
        req.sessionId,
      ]);
      return { message: "Administrator MFA is enabled." };
    },
  );
  app.post(
    "/api/v1/auth/mfa/verify",
    { preHandler: authenticate },
    async (req, reply) => {
      if (!csrfOk(req))
        return reply.code(403).send({
          error: { code: "CSRF_INVALID", message: "Refresh and try again." },
        });
      const { code } = req.body as any;
      const { rows } = await query<any>(
        "SELECT mfa_secret_enc,mfa_enabled FROM users WHERE id=$1",
        [req.actor!.id],
      );
      if (
        !rows[0]?.mfa_enabled ||
        !rows[0]?.mfa_secret_enc ||
        !verifyTotp(decryptSecret(rows[0].mfa_secret_enc), String(code ?? ""))
      )
        return reply.code(401).send({
          error: {
            code: "MFA_CODE_INVALID",
            message: "Authenticator code is invalid.",
          },
        });
      await query("UPDATE user_sessions SET mfa_verified=true WHERE id=$1", [
        req.sessionId,
      ]);
      return { message: "Administrator session verified." };
    },
  );
  app.post(
    "/api/v1/auth/password/reset/request",
    { config: { rateLimit: { max: 5, timeWindow: "1 hour" } } },
    async (req) => {
      const identifier = String((req.body as any)?.identifier ?? "").trim();
      const canonical = identifier.includes("@")
        ? normalizeEmail(identifier)
        : normalizeUsername(identifier);
      const { rows } = await query<any>(
        "SELECT id,email FROM users WHERE (email_canonical=$1 OR username_canonical=$1) AND status='active' AND email_verified_at IS NOT NULL",
        [canonical],
      );
      let devResetUrl: string | undefined;
      if (rows[0]) {
        const token = opaqueToken();
        const { rows: tokenRows } = await query<any>(
          `INSERT INTO auth_tokens(user_id,purpose,token_hash,expires_at)
        VALUES($1,'password_reset',$2,now()+interval '30 minutes') RETURNING id`,
          [rows[0].id, tokenHash(token)],
        );
        const { rows: handoff } = await query<any>(
          `INSERT INTO secret_handoffs(user_id,encrypted_secret,expires_at) VALUES($1,$2,now()+interval '10 minutes') RETURNING id`,
          [rows[0].id, encryptSecret(token)],
        );
        await query(
          `INSERT INTO outbox_events(event_type,dedup_key,payload_json) VALUES('auth.password_reset_requested',$1,$2::jsonb)`,
          [
            `password-reset:${rows[0].id}:${Date.now()}`,
            JSON.stringify({
              userId: rows[0].id,
              handoffId: handoff[0].id,
              tokenId: tokenRows[0].id,
            }),
          ],
        );
        if (process.env.NODE_ENV !== "production")
          devResetUrl = `${process.env.WEB_ORIGIN ?? "http://localhost:5173"}/?reset=${encodeURIComponent(token)}`;
      }
      return {
        message: "If that account exists, a password reset link has been sent.",
        ...(devResetUrl ? { devResetUrl } : {}),
      };
    },
  );
  app.post(
    "/api/v1/auth/password/reset/complete",
    { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const b = req.body as any;
      const token = String(b?.token ?? "");
      const password = String(b?.password ?? "");
      if (
        password.length < 8 ||
        /^(password|12345678|qwerty123|letmein)/i.test(password)
      )
        return reply.code(400).send({
          error: {
            code: "WEAK_PASSWORD",
            message:
              "Choose a password of at least 8 characters that is not commonly used.",
          },
        });
      const { rows } = await query<any>(
        `SELECT id,user_id FROM auth_tokens WHERE token_hash=$1 AND purpose='password_reset' AND used_at IS NULL AND expires_at>now()`,
        [tokenHash(token)],
      );
      if (!rows[0])
        return reply.code(400).send({
          error: {
            code: "TOKEN_INVALID",
            message: "This reset link is invalid or expired.",
          },
        });
      await query("UPDATE users SET password_hash=$1 WHERE id=$2", [
        await bcrypt.hash(password, 12),
        rows[0].user_id,
      ]);
      await query(
        "UPDATE auth_tokens SET used_at=now() WHERE user_id=$1 AND purpose='password_reset' AND used_at IS NULL",
        [rows[0].user_id],
      );
      await query(
        "UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
        [rows[0].user_id],
      );
      return { message: "Password reset. Sign in with your new password." };
    },
  );
  app.post(
    "/api/v1/auth/password/change",
    {
      preHandler: requireAuth(),
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
    },
    async (req, reply) => {
      const b = req.body as any;
      const currentPassword = String(b?.currentPassword ?? "");
      const password = String(b?.password ?? "");
      if (
        password.length < 8 ||
        /^(password|12345678|qwerty123|letmein)/i.test(password)
      )
        return reply.code(400).send({
          error: {
            code: "WEAK_PASSWORD",
            message:
              "Choose a password of at least 8 characters that is not commonly used.",
          },
        });
      const { rows } = await query<any>(
        "SELECT password_hash FROM users WHERE id=$1",
        [req.actor!.id],
      );
      if (
        !rows[0] ||
        !(await bcrypt.compare(currentPassword, rows[0].password_hash))
      )
        return reply.code(401).send({
          error: {
            code: "PASSWORD_INVALID",
            message: "Current password is incorrect.",
          },
        });
      await query(
        "UPDATE users SET password_hash=$1,updated_at=now() WHERE id=$2",
        [await bcrypt.hash(password, 12), req.actor!.id],
      );
      await query(
        "UPDATE auth_tokens SET used_at=now() WHERE user_id=$1 AND purpose='password_reset' AND used_at IS NULL",
        [req.actor!.id],
      );
      await query(
        "UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
        [req.actor!.id],
      );
      reply.clearCookie(COOKIE, { path: "/" });
      return { message: "Password changed. Sign in again on your devices." };
    },
  );
  app.post(
    "/api/v1/auth/logout",
    {
      preHandler: requireAuth({
        allowLoginRestricted: true,
        allowBeforeMfa: true,
      }),
    },
    async (req, reply) => {
      await query("UPDATE user_sessions SET revoked_at=now() WHERE id=$1", [
        req.sessionId,
      ]);
      reply.clearCookie(COOKIE, { path: "/" });
      return { message: "Signed out." };
    },
  );
  app.get("/api/v1/me", { preHandler: authenticate }, async (req) => {
    const { rows } = await query<any>(
      `SELECT u.id,u.email,u.username_display,u.mfa_enabled,p.verification_status,p.verification_restriction_on,
      p.bio,p.avatar_media_id,p.university_id,p.campus_id,p.academic_unit_id,p.batch,
      COALESCE((SELECT array_agg(r.name) FROM admin_role_assignments a JOIN admin_roles r ON r.id=a.role_id WHERE a.user_id=u.id AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>now())),'{}') AS roles
      FROM users u LEFT JOIN student_profiles p ON p.user_id=u.id WHERE u.id=$1`,
      [req.actor!.id],
    );
    return {
      actor: {
        ...rows[0],
        current_session_id: req.sessionId,
        role: rows[0]?.roles?.[0],
        verificationStatus: rows[0]?.verification_status ?? "unverified",
        mfa_verified: req.mfaVerified,
      },
    };
  });
  app.get("/api/v1/me/sessions", { preHandler: requireAuth() }, async (req) => {
    const { rows } = await query<any>(
      `SELECT id,device_type,os,browser,last_active_at,expires_at,created_at
      FROM user_sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() ORDER BY last_active_at DESC`,
      [req.actor!.id],
    );
    return { sessions: rows };
  });
  app.delete(
    "/api/v1/me/sessions/:id",
    { preHandler: requireAuth() },
    async (req, reply) => {
      const { id } = req.params as any;
      const { rowCount } = await query(
        "UPDATE user_sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL",
        [id, req.actor!.id],
      );
      return rowCount
        ? { message: "Session revoked." }
        : reply.code(404).send({
            error: { code: "NOT_FOUND", message: "Session not found." },
          });
    },
  );
  app.post(
    "/api/v1/me/sessions/revoke-others",
    { preHandler: requireAuth() },
    async (req) => {
      const { rowCount } = await query(
        "UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL",
        [req.actor!.id, req.sessionId],
      );
      return {
        revoked: rowCount ?? 0,
        message: "Other active sessions have been signed out.",
      };
    },
  );
}

function csrfOk(req: FastifyRequest) {
  const csrf = req.headers["x-csrf-token"];
  return typeof csrf === "string" && safeEqual(tokenHash(csrf), req.csrf ?? "");
}
