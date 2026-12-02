import type { FetchedPage } from './fetcher.js';

/**
 * An optional last fetch tier that a deployment can plug in, for pages the built-in tiers (plain
 * HTTP, then a headless browser) could not read. The open-source server runs without one: it
 * returns whatever the built-in tiers got.
 */
export interface FallbackTier {
  /** The `renderedWith` value reported for pages this tier fetched. */
  readonly label: string;
  /** False while the tier has nothing to work with, for example before its credentials are stored. */
  ready(): Promise<boolean>;
  /**
   * Judges a page the built-in tiers fetched.
   * `refused`: the site answered with a refusal instead of the page, and the browser would get the same.
   * `suspect`: the status suggests a refusal; the browser may still do better.
   */
  assess(page: { statusCode: number; rawHtml: string; markdown: string }): 'refused' | 'suspect' | undefined;
  fetch(url: string, opts: { timeoutMs: number }): Promise<FetchedPage>;
}

let tier: FallbackTier | undefined;

/** Called once at start-up by a deployment that has a fallback tier. */
export function registerFallback(value: FallbackTier | undefined): void {
  tier = value;
}

export const getFallback = (): FallbackTier | undefined => tier;
