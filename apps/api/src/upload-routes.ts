import type { User } from "@cloudvault/db";
import { itemIdSchema, maxUploadParts, uploadInitSchema, uploadPartSchema } from "@cloudvault/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ApiError } from "./errors";
import type { AuthStore } from "./security-store";
import type { UploadService } from "./upload-service";
import { parseInput } from "./validation";

const uploads = "/api/v1/uploads";
const session = `${uploads}/:id`;
const params = z.object({ id: itemIdSchema });
const partParams = params.extend({
  partNumber: z.string().regex(/^[1-9]\d{0,4}$/).transform(Number).pipe(z.int().max(maxUploadParts)),
});
const statusQuery = z.strictObject({ refresh: z.enum(["true", "false"]).default("true") });

export function registerUploadRoutes(
  app: FastifyInstance,
  service: UploadService,
  requireUser: (request: FastifyRequest) => Promise<User>,
  limiter: AuthStore,
  initLimit: number,
) {
  const owner = async (request: FastifyRequest) => (await requireUser(request)).id;
  const id = (request: FastifyRequest) => parseInput(params, request.params).id;

  app.post(`${uploads}/init`, async (request, reply) => {
    const ownerId = await owner(request);
    const retry = await limiter.consume("upload:init", ownerId, initLimit, 60);
    if (retry > 0) {
      reply.header("Retry-After", retry);
      throw new ApiError(429, "RATE_LIMITED", "Wait before starting another upload.");
    }
    const status = await service.init(ownerId, parseInput(uploadInitSchema, request.body));
    return reply.code(201).send(status);
  });

  app.get(`${session}/status`, async (request) => {
    return service.status(await owner(request), id(request), parseInput(statusQuery, request.query).refresh === "true");
  });

  app.post(`${session}/parts/:partNumber/presign`, async (request) => {
    const ownerId = await owner(request);
    const { id, partNumber } = parseInput(partParams, request.params);
    return service.presign(ownerId, id, partNumber);
  });

  app.post(`${session}/parts/:partNumber/complete`, async (request, reply) => {
    const ownerId = await owner(request);
    const { id, partNumber } = parseInput(partParams, request.params);
    await service.acknowledge(ownerId, id, partNumber, parseInput(uploadPartSchema, request.body));
    return reply.code(204).send();
  });

  app.post(`${session}/complete`, async (request) => service.complete(await owner(request), id(request)));

  app.delete(session, async (request, reply) => {
    await service.abort(await owner(request), id(request));
    return reply.code(204).send();
  });
}
