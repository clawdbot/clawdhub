import { createFileRoute } from "@tanstack/react-router";
import { serveAiCatalog } from "../../lib/aiCatalog.server";

export const Route = createFileRoute("/.well-known/ai-catalog.json")({
  server: {
    handlers: {
      GET: ({ request }) => serveAiCatalog(request),
      HEAD: ({ request }) => serveAiCatalog(request),
    },
  },
});
