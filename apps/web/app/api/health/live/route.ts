import { apiRoute } from "@/lib/api";
import { serviceVersion } from "@/lib/log";

export const dynamic = "force-dynamic";

function handleGET() {
  return Response.json(
    { status: "ok", service: "wallaby", version: serviceVersion() },
    { headers: { "cache-control": "no-store" } },
  );
}

export const GET = apiRoute(handleGET);
