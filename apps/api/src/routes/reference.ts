import type { FastifyInstance } from "fastify";
import { query } from "../db.js";
import { requireAuth } from "../auth.js";

export function registerReferenceRoutes(app: FastifyInstance) {
  app.get(
    "/api/v1/admin/reference",
    { preHandler: requireAuth({ permission: "reference.manage" }) },
    async () => {
      const [universities, campuses, units, categories] = await Promise.all([
        query<any>(
          "SELECT id,name,code,is_active FROM universities ORDER BY name",
        ),
        query<any>(
          "SELECT id,university_id,name,is_active FROM campuses ORDER BY name",
        ),
        query<any>(
          "SELECT id,university_id,campus_id,name,catalogue_status,is_active FROM academic_units ORDER BY name",
        ),
        query<any>(
          "SELECT id,module,name,is_active FROM categories ORDER BY module,name",
        ),
      ]);
      return {
        universities: universities.rows,
        campuses: campuses.rows,
        academicUnits: units.rows,
        categories: categories.rows,
      };
    },
  );
  app.get("/api/v1/reference/universities", async () => {
    const { rows } = await query(
      "SELECT id,name,code FROM universities WHERE is_active=true ORDER BY name",
    );
    return { universities: rows };
  });
  app.get("/api/v1/reference/universities/:id/campuses", async (req) => {
    const { id } = req.params as any;
    const { rows } = await query(
      "SELECT id,name FROM campuses WHERE university_id=$1 AND is_active=true ORDER BY name",
      [id],
    );
    return { campuses: rows };
  });
  app.get("/api/v1/reference/campuses/:id/academic-units", async (req) => {
    const { id } = req.params as any;
    const { rows } = await query(
      `SELECT id,name,classification FROM academic_units WHERE campus_id=$1 AND is_active=true
      AND catalogue_status='confirmed' ORDER BY name`,
      [id],
    );
    return { campusId: id, academicUnits: rows };
  });
  app.get("/api/v1/categories", async (req) => {
    const { module } = req.query as any;
    if (!["marketplace", "lost_found"].includes(module))
      return { categories: [] };
    const { rows } = await query(
      "SELECT id,parent_id,name FROM categories WHERE module=$1 AND is_active=true ORDER BY sort_order,name",
      [module],
    );
    return { categories: rows };
  });
  app.post(
    "/api/v1/admin/categories",
    { preHandler: requireAuth({ permission: "reference.manage" }) },
    async (req, reply) => {
      const { module, name, parentId } = req.body as any;
      if (
        !["marketplace", "lost_found"].includes(module) ||
        !String(name ?? "").trim()
      )
        return reply.code(400).send({
          error: {
            code: "INVALID_CATEGORY",
            message: "A valid module and category name are required.",
          },
        });
      const { rows } = await query(
        `INSERT INTO categories(module,name,parent_id) VALUES($1,$2,$3) RETURNING id,module,name,parent_id`,
        [module, String(name).trim(), parentId ?? null],
      );
      return reply.code(201).send({ category: rows[0] });
    },
  );
  app.post(
    "/api/v1/admin/universities",
    { preHandler: requireAuth({ permission: "reference.manage" }) },
    async (req, reply) => {
      const b = req.body as any;
      const name = String(b?.name ?? "").trim();
      const code = String(b?.code ?? "")
        .trim()
        .toUpperCase();
      if (name.length < 2 || code.length < 2)
        return reply.code(400).send({
          error: {
            code: "INVALID_UNIVERSITY",
            message: "University name and code are required.",
          },
        });
      const { rows } = await query<any>(
        "INSERT INTO universities(name,code) VALUES($1,$2) RETURNING id,name,code,is_active",
        [name, code],
      );
      return reply.code(201).send({ university: rows[0] });
    },
  );
  app.post(
    "/api/v1/admin/campuses",
    { preHandler: requireAuth({ permission: "reference.manage" }) },
    async (req, reply) => {
      const b = req.body as any;
      const name = String(b?.name ?? "").trim();
      if (!b?.universityId || name.length < 2)
        return reply.code(400).send({
          error: {
            code: "INVALID_CAMPUS",
            message: "University and campus name are required.",
          },
        });
      const { rows } = await query<any>(
        "INSERT INTO campuses(university_id,name) VALUES($1,$2) RETURNING id,university_id,name,is_active",
        [b.universityId, name],
      );
      return reply.code(201).send({ campus: rows[0] });
    },
  );
  app.post(
    "/api/v1/admin/academic-units",
    { preHandler: requireAuth({ permission: "reference.manage" }) },
    async (req, reply) => {
      const b = req.body as any;
      const name = String(b?.name ?? "").trim();
      if (!b?.universityId || !b?.campusId || name.length < 2)
        return reply.code(400).send({
          error: {
            code: "INVALID_ACADEMIC_UNIT",
            message: "University, campus, and academic-unit name are required.",
          },
        });
      const { rows } = await query<any>(
        `INSERT INTO academic_units(university_id,campus_id,name,classification,catalogue_status)
      VALUES($1,$2,$3,$4,$5) RETURNING id,university_id,campus_id,name,classification,catalogue_status,is_active`,
        [
          b.universityId,
          b.campusId,
          name,
          b.classification ?? null,
          b.confirmed === true ? "confirmed" : "provisional",
        ],
      );
      return reply.code(201).send({ academicUnit: rows[0] });
    },
  );
  app.patch(
    "/api/v1/admin/reference/:kind/:id/status",
    { preHandler: requireAuth({ permission: "reference.manage" }) },
    async (req, reply) => {
      const { kind, id } = req.params as any;
      const { active } = req.body as any;
      const table: Record<string, string> = {
        universities: "universities",
        campuses: "campuses",
        academic_units: "academic_units",
        categories: "categories",
      };
      if (!table[kind] || typeof active !== "boolean")
        return reply.code(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "Choose an allowed reference type and active state.",
          },
        });
      const { rows } = await query<any>(
        `UPDATE ${table[kind]} SET is_active=$1 WHERE id=$2 RETURNING id,is_active`,
        [active, id],
      );
      if (!rows[0])
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Reference record not found.",
          },
        });
      return { reference: rows[0] };
    },
  );
}
