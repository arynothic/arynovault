import type { DriveRepository, User } from "@cloudvault/db";
import {
  copyFolderSchema, createFolderSchema, driveListSchema, drivePageSchema, driveSearchSchema,
  itemIdSchema, updateDriveItemSchema,
} from "@cloudvault/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { parseInput } from "./validation";

const itemParams = z.object({ itemId: itemIdSchema });
const drive = "/api/v1/drive";
const item = `${drive}/items/:itemId`;

export function registerDriveRoutes(
  app: FastifyInstance,
  repository: DriveRepository,
  requireUser: (request: FastifyRequest) => Promise<User>,
) {
  const owner = async (request: FastifyRequest) => (await requireUser(request)).id;
  const id = (request: FastifyRequest) => parseInput(itemParams, request.params).itemId;

  app.get(`${drive}/items`, async (request) => {
    return repository.list(await owner(request), parseInput(driveListSchema, request.query));
  });

  app.get(item, async (request) => {
    return { item: await repository.get(await owner(request), id(request)) };
  });

  app.get(`${item}/breadcrumbs`, async (request) => {
    return { items: await repository.breadcrumbs(await owner(request), id(request)) };
  });

  app.get(`${item}/activity`, async (request) => {
    return repository.itemActivity(await owner(request), id(request), parseInput(drivePageSchema, request.query));
  });

  app.post(`${drive}/folders`, async (request, reply) => {
    const folder = await repository.createFolder(await owner(request), parseInput(createFolderSchema, request.body));
    return reply.code(201).send({ item: folder });
  });

  app.patch(item, async (request) => {
    return { item: await repository.update(await owner(request), id(request), parseInput(updateDriveItemSchema, request.body)) };
  });

  app.delete(item, async (request, reply) => {
    await repository.trash(await owner(request), id(request));
    return reply.code(204).send();
  });

  app.post(`${item}/restore`, async (request) => {
    return { item: await repository.restore(await owner(request), id(request)) };
  });

  app.post(`${item}/copy`, async (request, reply) => {
    const copy = await repository.copyFolder(await owner(request), id(request), parseInput(copyFolderSchema, request.body ?? {}));
    return reply.code(201).send({ item: copy });
  });

  app.delete(`${item}/permanent`, async (request, reply) => {
    await repository.purge(await owner(request), id(request));
    return reply.code(204).send();
  });

  app.get("/api/v1/search", async (request) => {
    return repository.search(await owner(request), parseInput(driveSearchSchema, request.query));
  });

  app.get("/api/v1/activity", async (request) => {
    return repository.activity(await owner(request), parseInput(drivePageSchema, request.query));
  });
}
