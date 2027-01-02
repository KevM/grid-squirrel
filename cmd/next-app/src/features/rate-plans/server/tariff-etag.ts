import { computeJsonETag, requestMatchesETag } from '@/lib/http-etag';
import { NextRequest, NextResponse } from 'next/server';

const PRIVATE_NO_CACHE = 'private, no-cache';
const PRIVATE_NO_STORE = 'private, no-store, max-age=0';

export function jsonWithETag(
  body: unknown,
  status = 200,
  cacheControl = PRIVATE_NO_STORE
): NextResponse {
  const { serialized, etag } = computeJsonETag(body);
  return new NextResponse(serialized, {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': cacheControl,
      ETag: etag,
    },
  });
}

export function conditionalTimelineResponse(req: NextRequest, body: unknown): NextResponse {
  const { serialized, etag } = computeJsonETag(body);
  if (requestMatchesETag(req, etag)) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        'Cache-Control': PRIVATE_NO_CACHE,
        ETag: etag,
      },
    });
  }
  return new NextResponse(serialized, {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': PRIVATE_NO_CACHE,
      ETag: etag,
    },
  });
}
