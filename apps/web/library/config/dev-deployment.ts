import "server-only";

import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDevDeploymentFromDirectory } from "application-settings/load-prism-config-sync";

const appRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

export const devDeployment = loadDevDeploymentFromDirectory(appRoot);

export const DEV_PORT = devDeployment.port;
export const DEV_HOST = devDeployment.host;
export const DEV_APP_URL = devDeployment.url;
export const DEV_APP_ORIGINS = devDeployment.origins;
