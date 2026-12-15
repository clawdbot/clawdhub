import { createContext } from "react";
import { fetchPackageFile } from "./packageApi";

export function fetchPublicTemplateFile(name: string, path: string, version?: string | null) {
  return fetchPackageFile(name, path, version, "anonymous");
}

// The publisher page may preview viewer-authorized files; web shortcuts never may.
export const TemplateFileReader = createContext(fetchPackageFile);
