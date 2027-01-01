// The one way Satlink writes to Catenary (SATL-39): open the bot's direct conversation with one
// person, and send a message to it. A reason is a fixed phrase with at most a status code: never a
// response body, the token, the handle or an error's own message (which can quote a header).

import { z } from "zod";

import { readCapped } from "../collector/collectors/probe-docker/read-capped.js";

const REQUEST_TIMEOUT_MS = 5_000;
const MAX_BODY_BYTES = 64 * 1024;

const Conversation = z.object({ id: z.uuid() });
// Catenary message ids are UUIDs (its `messages.id` is a UUID primary key).
const SentMessage = z.object({ id: z.uuid() });

export type CatenaryResult<T> =
  | { ok: true; value: T }
  /** `status` is the HTTP status when Catenary answered; absent when it did not (no answer). */
  | { ok: false; reason: string; status?: number };

export interface CatenaryClient {
  /** Find-or-create, so asking again is harmless; returns the conversation id. */
  openDirect(handle: string, signal: AbortSignal): Promise<CatenaryResult<string>>;
  /**
   * `clientId` is Catenary's dedup key: a retry with the same one adds no second message, and
   * answers with the original. `replyTo` is the id of the message this one answers; Catenary drops
   * a target it does not know and stores the message plain. The value is the id Catenary gave the
   * message, or null when a 2xx answer carried none: that still counts as sent.
   */
  send(
    conversationId: string,
    clientId: string,
    text: string,
    replyTo: string | null,
    signal: AbortSignal,
  ): Promise<CatenaryResult<string | null>>;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export function createCatenaryClient(config: {
  url: string;
  token: string;
  /** Injectable so tests never touch the network. */
  fetch?: Fetch;
}): CatenaryClient {
  const fetchImpl = config.fetch ?? ((url, init) => fetch(url, init));
  const base = config.url.replace(/\/+$/, "");

  async function post(
    what: string,
    path: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<CatenaryResult<string>> {
    try {
      const res = await fetchImpl(`${base}${path}`, {
        method: "POST",
        // Never followed: a redirect would carry the bearer somewhere else.
        redirect: "manual",
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
      if (res.status < 200 || res.status >= 300) {
        await res.body?.cancel();
        return {
          ok: false,
          reason: `catenary ${what} failed: HTTP ${res.status}`,
          status: res.status,
        };
      }
      const text = await readCapped(res, MAX_BODY_BYTES);
      if (text === null) return { ok: false, reason: `catenary ${what} failed: oversize answer` };
      return { ok: true, value: text };
    } catch {
      return { ok: false, reason: `catenary ${what} failed: no answer` };
    }
  }

  return {
    async openDirect(handle, signal) {
      const res = await post("open conversation", "/conversations/direct", { handle }, signal);
      if (!res.ok) return res;
      let doc: unknown;
      try {
        doc = JSON.parse(res.value);
      } catch {
        doc = null;
      }
      const parsed = Conversation.safeParse(doc);
      return parsed.success
        ? { ok: true, value: parsed.data.id }
        : { ok: false, reason: "catenary open conversation failed: no conversation id" };
    },
    async send(conversationId, clientId, text, replyTo, signal) {
      const res = await post(
        "send",
        `/conversations/${encodeURIComponent(conversationId)}/messages`,
        { client_id: clientId, text, ...(replyTo ? { reply_to_message_id: replyTo } : {}) },
        signal,
      );
      if (!res.ok) return res;
      let doc: unknown;
      try {
        doc = JSON.parse(res.value);
      } catch {
        doc = null;
      }
      const parsed = SentMessage.safeParse(doc);
      return { ok: true, value: parsed.success ? parsed.data.id : null };
    },
  };
}
