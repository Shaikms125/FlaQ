import * as Y from "yjs";

/**
 * Write rules for inbound client updates.
 *
 * A decoded update is *not* integrated yet: a `Y.ContentType` read off the wire is
 * an empty shell, so element fields cannot be read from it. They arrive as sibling
 * structs whose `parent` is the ID of that shell. Everything below therefore
 * reconstructs elements from the struct list instead of reading the Y.Map.
 */

export const LIMITS = {
  frameBytes: 64 * 1024,
  points: 2048,
  text: 2000,
  coord: 1_000_000,
  strokeWidth: 128,
  fontSize: 200,
  idLength: 64,
  elements: 20_000,
};

const ELEMENT_TYPES = new Set(["stroke", "line", "arrow", "rect", "ellipse", "text", "sticky"]);
const IMMUTABLE_KEYS = new Set(["_id", "clientId", "createdBy", "createdAt"]);
const KNOWN_KEYS = new Set([
  "_id", "clientId", "createdBy", "createdAt", "type", "color",
  "strokeWidth", "opacity", "points", "x", "y", "w", "h", "x2", "y2", "text", "fontSize",
]);
const COLOR_RE = /^(ink|#[0-9a-fA-F]{3,8}|rgba?\([\d.,\s%]+\))$/;

export const elementsOf = (doc: Y.Doc) => doc.getArray<Y.Map<unknown>>("elements");
export const moderatedOf = (doc: Y.Doc) => doc.getArray<string>("moderated");

/**
 * Hocuspocus closes the socket with `error.code`, and the provider only resets its
 * local document on 4205. Any other code would leave the rejected edit in the
 * client doc, which it would replay on every reconnect forever.
 */
export function deny(reason: string): never {
  const err = new Error(reason) as Error & { code: number; reason: string };
  err.code = 4205;
  err.reason = reason;
  throw err;
}

const idKey = (id: Y.ID) => `${id.client}:${id.clock}`;

function finite(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function shortString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function validPoints(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length > LIMITS.points || value.length % 2 !== 0) return false;
  return value.every((n) => finite(n, -LIMITS.coord, LIMITS.coord));
}

function validateField(key: string, value: unknown): void {
  if (!KNOWN_KEYS.has(key)) deny(`Unknown element field: ${key}`);
  switch (key) {
    case "_id":
    case "clientId":
    case "createdBy":
      if (!shortString(value, LIMITS.idLength)) deny(`Invalid ${key}`);
      return;
    case "type":
      if (typeof value !== "string" || !ELEMENT_TYPES.has(value)) deny("Invalid element type");
      return;
    case "color":
      if (typeof value !== "string" || value.length > 32 || !COLOR_RE.test(value)) deny("Invalid color");
      return;
    case "points":
      if (!validPoints(value)) deny("Invalid stroke points");
      return;
    case "text":
      if (typeof value !== "string" || value.length > LIMITS.text) deny("Text is too long");
      return;
    case "strokeWidth":
      if (!finite(value, 0.25, LIMITS.strokeWidth)) deny("Invalid stroke width");
      return;
    case "opacity":
      if (!finite(value, 0, 1)) deny("Invalid opacity");
      return;
    case "fontSize":
      if (!finite(value, 4, LIMITS.fontSize)) deny("Invalid font size");
      return;
    case "w":
    case "h":
      if (!finite(value, 0, LIMITS.coord)) deny("Invalid size");
      return;
    case "createdAt":
      if (!finite(value, 0, Number.MAX_SAFE_INTEGER)) deny("Invalid timestamp");
      return;
    default:
      if (!finite(value, -LIMITS.coord, LIMITS.coord)) deny(`Invalid ${key}`);
  }
}

function validateElement(fields: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(fields)) validateField(key, value);
  for (const required of ["_id", "clientId", "createdBy", "type", "color", "strokeWidth", "opacity"]) {
    if (fields[required] === undefined) deny(`Element is missing ${required}`);
  }
  if (fields._id !== fields.clientId) deny("Element id mismatch");
  if (fields.type === "stroke" && !validPoints(fields.points)) deny("Stroke has no points");
}

interface FieldWrite {
  key: string;
  parent: Y.ID;
  sub: string;
  value: unknown;
}

function ownerMapOf(doc: Y.Doc, parent: Y.ID): Y.Map<unknown> {
  const found = liveItem(doc, parent);
  if (!found || !(found.content instanceof Y.ContentType)) {
    deny("Edit targets an unknown element");
  }
  const type = found.content.type;
  if (!(type instanceof Y.Map)) deny("Edit targets an unknown element");
  return type;
}

function liveItem(doc: Y.Doc, id: Y.ID): Y.Item | null {
  try {
    const found = Y.getItem(doc.store, id);
    return found instanceof Y.Item ? found : null;
  } catch {
    return null;
  }
}

/** Integrated parents are type instances; decoded ones are root names or IDs. */
function normalizeParent(parent: unknown): string | Y.ID | null {
  if (typeof parent === "string") return parent;
  if (parent instanceof Y.ID) return parent;
  if (parent && typeof parent === "object") {
    const type = parent as Y.AbstractType<unknown>;
    if (type._item) return type._item.id;
    try {
      return Y.findRootTypeKey(type);
    } catch {
      return null;
    }
  }
  return null;
}

/** Walks a root's live list and rejects deletions the caller does not own. */
function assertDeletions(
  start: Y.Item | null,
  ds: ReturnType<typeof Y.decodeUpdate>["ds"],
  userId: string,
  isTeacher: boolean,
  foreignReason: string
): void {
  for (let item = start; item !== null; item = item.right) {
    if (item.deleted) continue;
    const ranges = ds.clients.get(item.id.client);
    if (!ranges) continue;
    const end = item.id.clock + item.length;
    if (!ranges.some((r) => r.clock < end && r.clock + r.len > item.id.clock)) continue;
    if (!isTeacher) {
      if (!(item.content instanceof Y.ContentType)) deny(foreignReason);
      const owner = (item.content.type as Y.Map<unknown>).get("createdBy");
      if (owner !== userId) deny(foreignReason);
    }
  }
}

export function assertWrite(
  doc: Y.Doc,
  decoded: ReturnType<typeof Y.decodeUpdate>,
  userId: string,
  isTeacher: boolean
): void {
  const inserts = new Map<string, Record<string, unknown>>();
  const writes: FieldWrite[] = [];

  const byId = new Map<string, Y.Item>();
  for (const struct of decoded.structs) {
    if (struct instanceof Y.Item) byId.set(idKey(struct.id), struct);
  }

  // Yjs only writes explicit parent info when an item has no origin, and it omits
  // `parentSub` in exactly the same case. Most structs therefore arrive with both
  // fields null and must inherit them from their left/right neighbour, which may
  // live in this update or already in the doc.
  const locate = (struct: Y.Item): { parent: string | Y.ID | null; sub: string | null } => {
    let cur = struct;
    const seen = new Set<string>();
    for (;;) {
      const parent = normalizeParent(cur.parent);
      if (parent !== null) return { parent, sub: cur.parentSub };
      const ref = cur.origin ?? cur.rightOrigin;
      if (!ref) return { parent: null, sub: cur.parentSub };
      const key = idKey(ref);
      if (seen.has(key)) return { parent: null, sub: cur.parentSub };
      seen.add(key);
      const next = byId.get(key) ?? liveItem(doc, ref);
      if (!next) return { parent: null, sub: cur.parentSub };
      cur = next;
    }
  };

  for (const struct of decoded.structs) {
    if (!(struct instanceof Y.Item)) continue;
    const { parent, sub } = locate(struct);

    if (sub === null) {
      if (parent === "elements") {
        // Anything but a Y.Map here crashes every reader that calls toJSON().
        if (!(struct.content instanceof Y.ContentType) || !(struct.content.type instanceof Y.Map)) {
          deny("Board elements must be objects");
        }
        inserts.set(idKey(struct.id), {});
      } else if (!isTeacher) {
        deny("Students may only edit board elements");
      }
      continue;
    }

    if (!(parent instanceof Y.ID)) {
      if (!isTeacher) deny("Students may only edit board elements");
      continue;
    }
    writes.push({
      key: idKey(parent),
      parent,
      sub,
      value: struct.content.getContent()[0],
    });
  }

  for (const write of writes) {
    const pending = inserts.get(write.key);
    if (pending) {
      pending[write.sub] = write.value;
      continue;
    }
    const map = ownerMapOf(doc, write.parent);
    if (IMMUTABLE_KEYS.has(write.sub)) deny("Element metadata is read-only");
    if (!isTeacher && map.get("createdBy") !== userId) deny("Not your element");
    validateField(write.sub, write.value);
  }

  if (inserts.size > 0) {
    const elements = elementsOf(doc);
    if (elements.length + inserts.size > LIMITS.elements) deny("This board is full");
    const seen = new Set<string>();
    for (let item = elements._start; item !== null; item = item.right) {
      if (item.deleted || !(item.content instanceof Y.ContentType)) continue;
      const id = (item.content.type as Y.Map<unknown>).get("_id");
      if (typeof id === "string") seen.add(id);
    }
    const moderated = new Set(moderatedOf(doc).toArray());
    for (const fields of inserts.values()) {
      validateElement(fields);
      if (!isTeacher && fields.createdBy !== userId) deny("Cannot author elements as someone else");
      const id = fields._id as string;
      // A duplicated id makes every client-side delete-by-id ambiguous.
      if (seen.has(id)) deny("Duplicate element id");
      if (moderated.has(id)) deny("This element was removed by the teacher");
      seen.add(id);
    }
  }

  if (decoded.ds.clients.size === 0) return;
  assertDeletions(elementsOf(doc)._start, decoded.ds, userId, isTeacher, "Not your element");
  if (!isTeacher) {
    assertDeletions(moderatedOf(doc)._start, decoded.ds, userId, false, "Students may not clear moderation");
  }
}