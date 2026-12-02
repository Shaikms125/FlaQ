import { Server, type Document } from "@hocuspocus/server";
import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import crypto from "node:crypto";
import { LIMITS, assertWrite, deny, elementsOf, moderatedOf } from "./rules";
import { releaseDocument, releaseSocket, sanitizeAwareness, type VerifiedUser } from "./awareness";

/**
 * Self-hosted realtime layer for the whiteboard.
 *
 * Ephemeral state (cursors, in-flight strokes, laser) rides Yjs Awareness and is
 * never written to a database. Durable elements live in a Y.Doc whose compacted
 * binary state is debounced into Convex every 5 s and on last disconnect.
 */

const CONVEX_SITE_URL = process.env.CONVEX_SITE_URL ?? "";
const SECRET = process.env.BOARD_SYNC_SECRET ?? "";
const PORT = Number(process.env.PORT ?? 1234);

if (!CONVEX_SITE_URL || !SECRET) {
  console.error("CONVEX_SITE_URL and BOARD_SYNC_SECRET must be set");
  process.exit(1);
}

const WARN_BYTES = 3 * 1024 * 1024;
const COMPACT_BYTES = 2 * 1024 * 1024;
const FORCE_COMPACT_BYTES = 6 * 1024 * 1024;

const locked = new Map<string, boolean>();
const versions = new Map<string, number>();
const warnedAt = new Map<string, number>();

interface Claims {
  b: string;
  u: string;
  r: "teacher" | "student";
  n: string;
  i: string | null;
  c: string;
  exp: number;
}

function verifyTicket(token: string, documentName: string): Claims {
  const [body, sig] = token.split(".");
  if (!body || !sig) throw new Error("Malformed ticket");
  const expected = crypto
    .createHmac("sha256", SECRET)
    .update(body)
    .digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error("Bad ticket signature");
  }
  const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Claims;
  if (claims.b !== documentName) throw new Error("Ticket board mismatch");
  if (claims.exp < Date.now()) throw new Error("Ticket expired");
  return claims;
}

async function convexPost(path: string, body: unknown): Promise<Response> {
  const res = await fetch(`${CONVEX_SITE_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-board-sync-key": SECRET },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Convex ${path} -> ${res.status}`);
  return res;
}

async function reportCount(boardId: string, count: number): Promise<void> {
  try {
    await convexPost("/board-sync/presence", { boardId, count });
  } catch (err) {
    console.error("presence report failed", err);
  }
}

interface LegacyRow {
  clientId: string;
  type: string;
  createdBy: string;
  createdAt: number;
  color: string;
  strokeWidth: number;
  opacity: number;
  points?: number[];
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
  text?: string;
  fontSize?: number;
}

function toYMap(row: Record<string, unknown>): Y.Map<unknown> {
  const map = new Y.Map<unknown>();
  for (const [k, value] of Object.entries(row)) {
    if (value !== undefined) map.set(k, value);
  }
  return map;
}

function seedLegacy(doc: Y.Doc, rows: LegacyRow[]): void {
  const elements = doc.getArray<Y.Map<unknown>>("elements");
  doc.transact(() => {
    for (const row of rows) {
      elements.push([toYMap({ ...row, _id: row.clientId })]);
    }
  }, "legacy-migration");
}

/**
 * Rebuilds a history-free document from the live elements. Only ever called with
 * zero connected peers: a fresh Y.Doc cannot merge with an old clock space, so
 * doing this while anyone is connected would fork the board.
 */
function compactedState(doc: Y.Doc): Uint8Array {
  const fresh = new Y.Doc();
  const elements = fresh.getArray<Y.Map<unknown>>("elements");
  const moderated = fresh.getArray<string>("moderated");
  fresh.transact(() => {
    for (const item of elementsOf(doc).toArray()) {
      elements.push([toYMap(item.toJSON() as Record<string, unknown>)]);
    }
    const tombstones = moderatedOf(doc).toArray();
    if (tombstones.length > 0) moderated.push(tombstones);
  });
  const bytes = Y.encodeStateAsUpdate(fresh);
  fresh.destroy();
  return bytes;
}

function notify(document: { broadcastStateless: (payload: string) => void }, message: unknown) {
  document.broadcastStateless(JSON.stringify(message));
}

interface Droppable {
  close: (event?: CloseEvent) => void;
  webSocket: { close: (code?: number, reason?: string) => void; readyState: number };
}

/**
 * Hocuspocus' own `close()` only sends a CLOSE protocol frame and leaves the
 * socket open, so the provider never runs its reconnect path. Close the transport
 * too, otherwise a rejected client sits there with a document nobody accepts.
 */
function drop(connection: Droppable, code: number, reason: string) {
  connection.close({ code, reason } as CloseEvent);
  if (connection.webSocket.readyState <= 1) connection.webSocket.close(code, reason);
}

/** Forget a loaded document so the next connection reloads it from Convex. */
function retire(documentName: string, document: Document) {
  if (server.hocuspocus.documents.get(documentName) === document) {
    server.hocuspocus.documents.delete(documentName);
  }
  releaseDocument(documentName);
  locked.delete(documentName);
  versions.delete(documentName);
  warnedAt.delete(documentName);
  void reportCount(documentName, 0);
  setTimeout(() => {
    try {
      document.destroy();
    } catch (err) {
      console.error("retire failed", documentName, err);
    }
  }, 0);
}

/**
 * Only Yjs *sync update* frames are inspected — sync-step reads and all Awareness
 * traffic still pass, so locked students can watch and point but cannot write ink.
 */
function assertFrame(
  documentName: string,
  document: Y.Doc,
  ctx: VerifiedUser | undefined,
  update: Uint8Array
): void {
  const isTeacher = ctx?.role === "teacher";
  if (update.byteLength > LIMITS.frameBytes) deny("Update is too large");

  const decoder = decoding.createDecoder(update);
  // Every frame is addressed with a varString documentName before the payload.
  decoding.readVarString(decoder);
  const messageType = decoding.readVarUint(decoder);
  if (messageType !== 0) return; // 0 = yjs-sync; 1 = awareness
  const syncType = decoding.readVarUint(decoder);
  // Both syncStep2 and update carry a client-authored update payload.
  if (syncType !== 1 && syncType !== 2) return;
  let decoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    decoded = Y.decodeUpdate(decoding.readVarUint8Array(decoder));
  } catch {
    return deny("Malformed update");
  }
  // The handshake exchanges empty updates; vetoing those would disconnect
  // locked students before they ever see the board.
  if (decoded.structs.length === 0 && decoded.ds.clients.size === 0) return;
  if (!isTeacher && locked.get(documentName)) deny("Board is locked");
  if (!ctx?.userId) deny("Unauthenticated write");
  assertWrite(document, decoded, ctx.userId, isTeacher);
}

const server: Server = new Server({
  port: PORT,
  // Batch persistence: at most one Convex write per 5 s of activity per board.
  debounce: 5000,
  maxDebounce: 10000,
  unloadImmediately: false,
  quiet: true,

  async onAuthenticate({ token, documentName }) {
    const claims = verifyTicket(token, documentName);
    return {
      userId: claims.u,
      role: claims.r,
      name: claims.n,
      imageUrl: claims.i,
      color: claims.c,
    };
  },

  async onLoadDocument({ document, documentName }) {
    const res = await convexPost("/board-sync/load", { boardId: documentName });
    const data = (await res.json()) as {
      bytes: string | null;
      storageUrl: string | null;
      legacy: LegacyRow[] | null;
      isLocked: boolean;
      version: number;
    };
    locked.set(documentName, data.isLocked);
    versions.set(documentName, data.version);

    if (data.bytes) {
      Y.applyUpdate(document, new Uint8Array(Buffer.from(data.bytes, "base64")));
    } else if (data.storageUrl) {
      const blob = await fetch(data.storageUrl);
      Y.applyUpdate(document, new Uint8Array(await blob.arrayBuffer()));
    } else if (data.legacy && data.legacy.length > 0) {
      seedLegacy(document, data.legacy);
    }
    return document;
  },

  /**
   * Write rules are enforced here, not just in the UI. Only Yjs *sync update*
   * frames are inspected — sync-step reads and all Awareness traffic still pass, so
   * locked students can watch and point but cannot write ink.
   */
  async beforeHandleMessage({ documentName, document, context, update, connection }) {
    try {
      assertFrame(documentName, document, context as VerifiedUser | undefined, update);
    } catch (err) {
      const e = err as { code?: number; reason?: string; message?: string };
      drop(connection, typeof e.code === "number" ? e.code : 4205, e.reason ?? e.message ?? "Rejected");
      throw err;
    }
  },

  async beforeHandleAwareness({ documentName, socketId, context, states, removedClients }) {
    sanitizeAwareness(
      documentName,
      socketId,
      context as VerifiedUser | undefined,
      states,
      removedClients
    );
  },

  async onStoreDocument({ document, documentName }) {
    let state = Y.encodeStateAsUpdate(document);

    if (state.byteLength > FORCE_COMPACT_BYTES) {
      // Stop the world: snapshot a history-free rebuild, reset every peer (their
      // provider drops its document on 4205) and retire this copy so the next
      // connection loads the compacted snapshot instead of the old clock space.
      const compacted = compactedState(document);
      const elementCount = elementsOf(document).length;
      // Close the write window before awaiting anything, or an edit landing
      // during the save would be dropped from the rebuild.
      for (const connection of [...document.connections.keys()]) {
        drop(connection, 4205, "Board is being compacted");
      }
      const version = (versions.get(documentName) ?? 0) + 1;
      await convexPost("/board-sync/save", {
        boardId: documentName,
        bytes: Buffer.from(compacted).toString("base64"),
        version,
        elementCount,
      });
      retire(documentName, document);
      return;
    }
    if (document.getConnectionsCount() === 0 && state.byteLength > COMPACT_BYTES) {
      state = compactedState(document);
    }

    if (state.byteLength > WARN_BYTES) {
      const last = warnedAt.get(documentName) ?? 0;
      if (Date.now() - last > 60_000) {
        warnedAt.set(documentName, Date.now());
        notify(document, {
          type: "board-warning",
          message: "This board is getting large. Export it and start a fresh one soon.",
        });
      }
    }

    const version = (versions.get(documentName) ?? 0) + 1;
    try {
      await convexPost("/board-sync/save", {
        boardId: documentName,
        bytes: Buffer.from(state).toString("base64"),
        version,
        elementCount: elementsOf(document).length,
      });
    } catch (err) {
      console.error("board save failed", documentName, err);
      notify(document, {
        type: "save-error",
        message: "Changes could not be saved. Keep this tab open and export your work.",
      });
      // Throwing keeps the document in memory so the next attempt can retry.
      throw err;
    }
    versions.set(documentName, version);
  },

  async connected({ documentName, instance }) {
    const count = instance.documents.get(documentName)?.getConnectionsCount() ?? 1;
    await reportCount(documentName, count);
  },

  async onDisconnect({ documentName, clientsCount, socketId }) {
    releaseSocket(documentName, socketId);
    await reportCount(documentName, clientsCount);
    if (clientsCount === 0) locked.delete(documentName);
  },

  async afterUnloadDocument({ documentName }) {
    releaseDocument(documentName);
    locked.delete(documentName);
    versions.delete(documentName);
    warnedAt.delete(documentName);
    await reportCount(documentName, 0);
  },

  async onRequest({ request, response }) {
    const url = request.url ?? "";
    const json = (status: number, payload: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
      // Hocuspocus swallows a falsy rejection and skips its default handler.
      return Promise.reject();
    };

    if (url.startsWith("/health")) {
      return json(200, { ok: true, documents: server.hocuspocus.documents.size });
    }
    const isLock = url.startsWith("/internal/lock");
    const isKick = url.startsWith("/internal/kick");
    if (!isLock && !isKick) return;
    if (request.headers["x-board-sync-key"] !== SECRET) {
      return json(403, { error: "Forbidden" });
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      boardId: string;
      isLocked?: boolean;
      deleted?: boolean;
      userId?: string;
    };
    const doc = server.hocuspocus.documents.get(body.boardId);

    if (isKick) {
      let kicked = 0;
      if (doc) {
        for (const connection of doc.connections.keys()) {
          const ctx = connection.context as VerifiedUser | undefined;
          if (ctx?.userId !== body.userId) continue;
          drop(connection, 4403, "You no longer have access to this board");
          kicked++;
        }
      }
      return json(200, { ok: true, kicked });
    }

    locked.set(body.boardId, body.isLocked ?? false);
    if (body.deleted) {
      if (doc) {
        for (const connection of doc.connections.keys()) {
          drop(connection, 4004, "Board deleted");
        }
        retire(body.boardId, doc);
      } else {
        releaseDocument(body.boardId);
        locked.delete(body.boardId);
        versions.delete(body.boardId);
        warnedAt.delete(body.boardId);
      }
    }
    return json(200, { ok: true, isLocked: locked.get(body.boardId) ?? false });
  },
});

server.listen().then(() => {
  console.log(`whiteboard realtime server listening on :${PORT}`);
});