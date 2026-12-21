import { defineHandler } from "nitro/h3";

// Existing files are served by Nitro first. Never render the SSR app's 404
// shell (and its more permissive CSP) for a missing relay resource.
export default defineHandler((event) => {
  event.res.status = 404;
  return "";
});
