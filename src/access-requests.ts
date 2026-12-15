const maxPages = 10;
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const cursorPattern = /^[A-Za-z0-9_.-]{1,1024}$/;

export function isAccessId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export async function findOpenRequest(
  environmentId: string,
  readPage: (_cursor: string | undefined) => Promise<string>,
): Promise<string | undefined> {
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    const page: unknown = JSON.parse(await readPage(cursor));
    if (
      !isRecord(page) ||
      !Array.isArray(page.items) ||
      !page.items.every(isOpenRequest) ||
      (page.nextCursor !== null &&
        (typeof page.nextCursor !== 'string' || !cursorPattern.test(page.nextCursor)))
    ) {
      throw new Error('Invalid Sotto Access request page.');
    }

    const nextCursor = page.nextCursor;
    if (nextCursor !== null && seenCursors.has(nextCursor)) {
      throw new Error('Repeated Sotto Access request cursor.');
    }

    const existing = page.items.find((item) => item.environment === environmentId);
    if (existing || nextCursor === null) return existing?.id;

    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  throw new Error('Sotto Access request page limit reached.');
}

interface OpenRequest {
  id: string;
  environment: string;
}

function isOpenRequest(item: unknown): item is OpenRequest {
  return (
    isRecord(item) &&
    typeof item.id === 'string' &&
    uuidPattern.test(item.id) &&
    isAccessId(item.environment) &&
    typeof item.label === 'string' &&
    (item.state === 'Pending' || item.state === 'Approved') &&
    typeof item.submittedAt === 'string'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
