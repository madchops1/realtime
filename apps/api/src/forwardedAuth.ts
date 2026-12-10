/**
 * Behind CloudFront the Lambda Function URL only accepts requests the distribution has signed, and
 * the signature takes over the Authorization header. The edge function (infra/api-edge.cjs) moves
 * the caller's own Authorization to X-Forwarded-Authorization first; this puts it back before the
 * app sees the request. It discards any value a caller sent under that name, so the header reaching
 * here is always the edge's. Without the edge in front (local runs, other hosting) nothing changes.
 */
export function restoreAuthorization(headers: Record<string, string | undefined> | undefined): void {
  if (!headers) return;
  const forwarded = headers['x-forwarded-authorization'];
  delete headers['x-forwarded-authorization'];
  if (forwarded !== undefined) headers.authorization = forwarded;
  // CloudFront's own signature is never a caller's credential.
  else if (headers.authorization?.startsWith('AWS4-HMAC-SHA256')) delete headers.authorization;
}
