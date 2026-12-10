import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { restoreAuthorization } from '../src/forwardedAuth.js';

const edge = createRequire(import.meta.url)(fileURLToPath(new URL('../../../infra/api-edge.cjs', import.meta.url))) as {
  handler(event: unknown): Promise<any>;
};
const SHA_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function edgeEvent(method: string, headers: Record<string, string>, body?: { data: string; encoding?: string; inputTruncated?: boolean }, uri = '/v1/account') {
  const cf: Record<string, Array<{ key: string; value: string }>> = {};
  for (const [k, v] of Object.entries(headers)) cf[k.toLowerCase()] = [{ key: k, value: v }];
  return { Records: [{ cf: { request: { method, uri, headers: cf, ...(body ? { body: { encoding: 'base64', inputTruncated: false, ...body } } : {}) } } }] };
}

describe('caller authorization behind the signed Function URL', () => {
  it('the edge moves Authorization aside and hashes the body', async () => {
    const out = await edge.handler(edgeEvent('POST', { Authorization: 'Bearer rt_live_x' }, { data: Buffer.from('abc').toString('base64') }));
    assert.equal(out.headers['x-forwarded-authorization'][0].value, 'Bearer rt_live_x');
    assert.equal(out.headers['x-amz-content-sha256'][0].value, SHA_ABC);
  });

  it('the edge hashes an empty body for a POST and leaves a GET alone', async () => {
    const post = await edge.handler(edgeEvent('POST', {}));
    assert.equal(post.headers['x-amz-content-sha256'][0].value, SHA_EMPTY);
    const get = await edge.handler(edgeEvent('GET', {}));
    assert.equal(get.headers['x-amz-content-sha256'], undefined);
  });

  it('the edge drops a forwarded header the caller sent themselves', async () => {
    const out = await edge.handler(edgeEvent('GET', { 'X-Forwarded-Authorization': 'Bearer spoofed' }));
    assert.equal(out.headers['x-forwarded-authorization'], undefined);
  });

  it('the edge refuses a body it was not shown in full', async () => {
    const out = await edge.handler(edgeEvent('POST', {}, { data: 'AAAA', inputTruncated: true }));
    assert.equal(out.status, '413');
    assert.equal(JSON.parse(out.body).error.code, 'PAYLOAD_TOO_LARGE');
  });

  it('the edge answers a scrape with no key itself, and passes one with a key on', async () => {
    for (const uri of ['/v1/scrape', '/v1/local-read']) {
      const keyless: Record<string, string>[] = [{}, { Authorization: 'AWS4-HMAC-SHA256 Credential=x' }, { Authorization: 'Bearer ' }, { 'X-API-Key': '' }];
      for (const headers of keyless) {
        const out = await edge.handler(edgeEvent('POST', headers, undefined, uri));
        assert.equal(out.status, '401');
        assert.deepEqual(JSON.parse(out.body), { success: false, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid API key' } });
      }
      const keyed: Record<string, string>[] = [{ Authorization: 'Bearer rt_live_x' }, { 'X-API-Key': 'rt_live_x' }];
      for (const headers of keyed) {
        const out = await edge.handler(edgeEvent('POST', headers, undefined, uri));
        assert.equal(out.status, undefined);
        assert.equal(out.uri, uri);
      }
    }
  });

  it('the edge leaves a keyless call to any other route, and a preflight, to the API', async () => {
    for (const uri of ['/mcp', '/health', '/v1/account', '/v1/billing/trial', '/oauth/token', '/v1/scrape/']) {
      assert.equal((await edge.handler(edgeEvent('POST', {}, undefined, uri))).status, undefined);
    }
    assert.equal((await edge.handler(edgeEvent('OPTIONS', {}, undefined, '/v1/scrape'))).status, undefined);
  });

  it('the Lambda puts the forwarded header back', () => {
    const headers: Record<string, string | undefined> = { 'x-forwarded-authorization': 'Bearer rt_live_x', authorization: 'AWS4-HMAC-SHA256 Credential=…' };
    restoreAuthorization(headers);
    assert.deepEqual(headers, { authorization: 'Bearer rt_live_x' });
  });

  it('the Lambda drops a bare CloudFront signature and keeps a direct Authorization', () => {
    const signed: Record<string, string | undefined> = { authorization: 'AWS4-HMAC-SHA256 Credential=…' };
    restoreAuthorization(signed);
    assert.deepEqual(signed, {});
    const direct: Record<string, string | undefined> = { authorization: 'Bearer rt_live_x' };
    restoreAuthorization(direct);
    assert.deepEqual(direct, { authorization: 'Bearer rt_live_x' });
    restoreAuthorization(undefined);
  });
});
