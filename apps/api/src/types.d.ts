import "fastify";
declare module "fastify" {
  interface FastifyRequest {
    actor?: {
      id: string;
      email: string;
      username: string;
      verificationStatus: string;
      role?: string;
    };
    sessionId?: string;
    csrf?: string;
    mfaVerified?: boolean;
  }
}
