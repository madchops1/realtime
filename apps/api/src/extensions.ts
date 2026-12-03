import type { FastifyInstance } from 'fastify';

/**
 * A deployment can add its own routes to the hosted API (for example operator tooling) without
 * changing this repository. The open-source server runs with none.
 */
export interface AppExtension {
  /**
   * Path prefixes whose routes check the caller themselves. The API-key check is skipped for them,
   * so every route under these prefixes must authenticate its own requests.
   */
  readonly selfAuthenticatedPrefixes: string[];
  register(app: FastifyInstance): void;
}

const extensions: AppExtension[] = [];

/** Called at start-up, before the app is built. */
export function registerExtension(extension: AppExtension): void {
  extensions.push(extension);
}

export const getExtensions = (): readonly AppExtension[] => extensions;
