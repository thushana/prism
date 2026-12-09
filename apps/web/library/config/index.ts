import appConfigJson from "../../config.app.json";
import prismConfigJson from "../../config.prism.json";
import {
  prismConfigBaseSchema,
  resolveAuthenticationGateMode,
  resolveSignInPathDropOff,
} from "application-settings/prism-config-schema";
import { appConfigSchema, type AppConfig } from "./schema";

/**
 * Client-safe app config from JSON only.
 * Dev deployment (port/host/url) lives in `./dev-deployment` — that module uses
 * `node:fs` and must stay off the client graph.
 */

export const appConfig: AppConfig = appConfigSchema.parse(appConfigJson);

export const prismConfig = prismConfigBaseSchema.parse(prismConfigJson);

/** Prism-standard app chrome (from config.prism.json → app). */
export const prismApp = prismConfig.app;

export const SIGN_IN_PATH_DROP_OFF = resolveSignInPathDropOff(prismConfig);

export const AUTH_GATE_MODE = resolveAuthenticationGateMode(prismConfig);
