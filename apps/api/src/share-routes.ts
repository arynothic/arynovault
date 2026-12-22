import type { User } from "@cloudvault/db";
import {
  collaboratorSchema, collaboratorUpdateSchema, createShareLinkSchema, itemIdSchema, redeemShareLinkSchema, userLookupSchema,
} from "@cloudvault/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ApiError } from "./errors";
import type { AuthStore } from "./security-store";
import { tokenDigest, type ShareService } from "./share-service";
import { parseInput } from "./validation";

const resource = "/api/v1/drive/items/:itemId/shares";
const itemParams = z.object({ itemId: itemIdSchema });
const userParams = itemParams.extend({ userId: itemIdSchema });
const linkParams = itemParams.extend({ linkId: itemIdSchema });

export function registerShareRoutes(
  app: FastifyInstance,
  service: ShareService,
  requireUser: (request: FastifyRequest) => Promise<User>,
  currentUser: (request: FastifyRequest) => Promise<User | undefined>,
  limiter: AuthStore,
) {
  const actor = async (request: FastifyRequest) => (await requireUser(request)).id;
  const item = (request: FastifyRequest) => parseInput(itemParams, request.params).itemId;

  async function checkRate(reply: FastifyReply, scope: string, subject: string, limit: number) {
    const retry = await limiter.consume(scope, subject, limit, 60);
    if (retry > 0) {
      reply.header("Retry-After", retry);
      throw new ApiError(429, "RATE_LIMITED", "Wait before trying again.");
    }
  }

  app.get("/api/v1/users/lookup", async (request, reply) => {
    await checkRate(reply, "share:lookup", await actor(request), 30);
    return { user: await service.lookup(parseInput(userLookupSchema, request.query).email) };
  });

  app.get(resource, async (request, reply) => {
    const ownerId = await actor(request);
    await checkRate(reply, "share:list", ownerId, 60);
    return service.list(ownerId, item(request));
  });

  app.post(`${resource}/collaborators`, async (request) => {
    const ownerId = await actor(request);
    const { email, role } = parseInput(collaboratorSchema, request.body);
    return { collaborator: await service.add(ownerId, item(request), email, role) };
  });

  app.patch(`${resource}/collaborators/:userId`, async (request) => {
    const ownerId = await actor(request);
    const { itemId, userId } = parseInput(userParams, request.params);
    return { collaborator: await service.change(ownerId, itemId, userId, parseInput(collaboratorUpdateSchema, request.body).role) };
  });

  app.delete(`${resource}/collaborators/:userId`, async (request, reply) => {
    const ownerId = await actor(request);
    const { itemId, userId } = parseInput(userParams, request.params);
    await service.revoke(ownerId, itemId, userId);
    return reply.code(204).send();
  });

  app.post(`${resource}/links`, async (request, reply) => {
    const ownerId = await actor(request);
    await checkRate(reply, "share:create", ownerId, 20);
    const response = await service.createLink(ownerId, item(request), parseInput(createShareLinkSchema, request.body));
    return reply.code(201).send(response);
  });

  app.delete(`${resource}/links/:linkId`, async (request, reply) => {
    const ownerId = await actor(request);
    await checkRate(reply, "share:revoke", ownerId, 60);
    const { itemId, linkId } = parseInput(linkParams, request.params);
    await service.revokeLink(ownerId, itemId, linkId);
    return reply.code(204).send();
  });

  app.post("/api/v1/shares/redeem", async (request, reply) => {
    await checkRate(reply, "share:redeem:ip", request.ip, 60);
    const input = parseInput(redeemShareLinkSchema, request.body);
    // Budget password guesses separately for each link and call site.
    if (input.password !== undefined) {
      await checkRate(reply, "share:redeem:password", JSON.stringify([request.ip, tokenDigest(input.token)]), 8);
    }
    const user = await currentUser(request);
    return service.redeem(user?.id ?? null, input);
  });
}
