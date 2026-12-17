import assert from "node:assert/strict";
import test from "node:test";
import type { FastifyReply, FastifyRequest } from "fastify";
import { previewRateLimit, rateLimitPerUser, sendLetterRateLimit } from "../src/modules/auth/rate-limit.js";

function call(hook: ReturnType<typeof rateLimitPerUser>, userId: string) {
  let status = 200;
  const reply = {
    code(value: number) { status = value; return this; },
    header() { return this; },
    send() { return this; }
  };
  const request = { sessionUser: { id: userId }, url: "/test", log: { warn() {} } };
  return hook(request as unknown as FastifyRequest, reply as unknown as FastifyReply).then(() => status);
}

test("предпросмотры не расходуют лимит отправки писем", async () => {
  const preview = rateLimitPerUser(previewRateLimit);
  const send = rateLimitPerUser(sendLetterRateLimit);
  for (let i = 0; i < sendLetterRateLimit.limit + 5; i += 1) {
    assert.equal(await call(preview, "user-previews"), 200);
  }
  assert.equal(await call(send, "user-previews"), 200);
});

test("лимит отправки писем срабатывает на своём счётчике", async () => {
  const send = rateLimitPerUser(sendLetterRateLimit);
  for (let i = 0; i < sendLetterRateLimit.limit; i += 1) {
    assert.equal(await call(send, "user-sends"), 200);
  }
  assert.equal(await call(send, "user-sends"), 429);
  assert.equal(await call(rateLimitPerUser(previewRateLimit), "user-sends"), 200);
});
