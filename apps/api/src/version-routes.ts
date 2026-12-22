import type { User } from "@cloudvault/db";
import { itemIdSchema, restoreVersionSchema, versionListSchema, versionQuerySchema } from "@cloudvault/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { parseInput } from "./validation";
import type { VersionService } from "./version-service";

const file = "/api/v1/files/:fileId";
const fileParams = z.object({ fileId: itemIdSchema });
const versionParams = fileParams.extend({ versionId: itemIdSchema });
const restoreParams = fileParams.extend({ restoreId: itemIdSchema });

export function registerVersionRoutes(
  app: FastifyInstance,
  service: VersionService,
  requireUser: (request: FastifyRequest) => Promise<User>,
) {
  const owner = async (request: FastifyRequest) => (await requireUser(request)).id;
  const id = (request: FastifyRequest) => parseInput(fileParams, request.params).fileId;

  app.get(`${file}/versions`, async (request) => {
    return service.list(await owner(request), id(request), parseInput(versionListSchema, request.query));
  });
  app.get(`${file}/download`, async (request) => {
    return service.download(await owner(request), id(request), parseInput(versionQuerySchema, request.query).versionId);
  });
  app.get(`${file}/preview`, async (request) => {
    return service.preview(await owner(request), id(request), parseInput(versionQuerySchema, request.query).versionId);
  });
  app.post(`${file}/versions/:versionId/restore`, async (request, reply) => {
    const ownerId = await owner(request);
    const { fileId, versionId } = parseInput(versionParams, request.params);
    const { requestId } = parseInput(restoreVersionSchema, request.body);
    const restored = await service.restore(ownerId, fileId, versionId, requestId);
    return reply.code(restored.state === "completed" ? 200 : 202).send(restored);
  });
  app.delete(`${file}/restores/:restoreId`, async (request, reply) => {
    const ownerId = await owner(request);
    const { fileId, restoreId } = parseInput(restoreParams, request.params);
    await service.cancelRestore(ownerId, fileId, restoreId);
    return reply.code(204).send();
  });
  app.delete(`${file}/versions/:versionId`, async (request, reply) => {
    const ownerId = await owner(request);
    const { fileId, versionId } = parseInput(versionParams, request.params);
    if (await service.delete(ownerId, fileId, versionId)) return reply.code(204).send();
    return reply.code(202).send({ status: "purge_pending" });
  });
}
