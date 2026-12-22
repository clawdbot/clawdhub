import { createFileRoute } from "@tanstack/react-router";
import { serveAiCatalog } from "../../lib/aiCatalog.server";

export const Route = createFileRoute("/$owner/ai-catalog.json")({
  server: {
    handlers: {
      GET: ({ request, params }) => serveAiCatalog(request, params.owner),
      HEAD: ({ request, params }) => serveAiCatalog(request, params.owner),
    },
  },
});
