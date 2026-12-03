import { readFileSync } from "node:fs";
import {
  activityUniverseEtag,
  activityUniversePaths,
  readActivityUniverseMeta,
} from "@/lib/server/activityUniversePayload";
import { activityUniverseTestFixture } from "@/lib/server/activityUniverseTestFixture";

// Serves the activity-universe binary columnar
// payload materialized by scripts/build-activity-universe-payload.ts.
// ETag = embeddingRunId + generatedAt (activityUniverseEtag) — a payload
// rebuild on an unchanged embedding run is a real, frequent case now that
// columns are derived at build time, and an embeddingRunId-only ETag served
// 304s that stranded browsers on the previous artifact. `?meta=1` returns the
// JSON meta (dicts + author coverage) that the map renders as the honest
// author-coverage label.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const fixtureEnabled =
    process.env.NEXT_PUBLIC_ACC_GRAPH_TEST === "1" &&
    process.env.ACC_ACTIVITY_TEST_FIXTURE === "1";
  const fixture = fixtureEnabled ? activityUniverseTestFixture() : null;
  const meta = fixture?.meta ?? readActivityUniverseMeta();
  if (!meta) {
    return Response.json(
      { error: "activity-universe artifact not built — run compute_activity_embeddings.py then build-activity-universe-payload.ts" },
      { status: 404 },
    );
  }
  const etag = activityUniverseEtag(meta);
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }
  const url = new URL(request.url);
  if (url.searchParams.get("meta") === "1") {
    return Response.json(meta, {
      headers: { ETag: etag, "Cache-Control": "public, max-age=0, must-revalidate" },
    });
  }
  // ponytail: whole-file bytes per request (~149.7 MB on the real artifact);
  // switch to a stream if concurrent readers ever matter on this single-user box.
  const bytes = fixture
    ? new Uint8Array(fixture.payload)
    : new Uint8Array(readFileSync(activityUniversePaths().bin));
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(bytes.byteLength),
      ETag: etag,
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}
