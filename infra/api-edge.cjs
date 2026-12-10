// Runs at CloudFront on every request to the API, just before CloudFront signs it for the Lambda
// Function URL. The Function URL only accepts requests signed by this distribution, and signing has
// two side effects this function makes up for:
//
//   1. The signature takes over the Authorization header, so the caller's own (their API key or
//      OAuth token) is moved to X-Forwarded-Authorization. src/lambda.ts moves it back.
//   2. Lambda refuses a signed request with a body unless X-Amz-Content-Sha256 carries the body's
//      SHA-256, and CloudFront does not compute it.
//
// Lambda@Edge shows this function at most 1 MB of the body, which is also the API's own limit.
'use strict';
const { createHash } = require('node:crypto');

exports.handler = async (event) => {
  const request = event.Records[0].cf.request;
  const headers = request.headers;

  delete headers['x-forwarded-authorization'];
  if (headers.authorization) {
    headers['x-forwarded-authorization'] = [{ key: 'X-Forwarded-Authorization', value: headers.authorization[0].value }];
  }

  const body = request.body;
  if (body && body.inputTruncated) {
    return {
      status: '413',
      statusDescription: 'Payload Too Large',
      headers: { 'content-type': [{ key: 'Content-Type', value: 'application/json; charset=utf-8' }] },
      body: JSON.stringify({
        success: false,
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is larger than 1 MB.' },
      }),
    };
  }
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
    const bytes = body && body.data ? Buffer.from(body.data, body.encoding === 'base64' ? 'base64' : 'utf8') : Buffer.alloc(0);
    headers['x-amz-content-sha256'] = [{ key: 'X-Amz-Content-Sha256', value: createHash('sha256').update(bytes).digest('hex') }];
  }
  return request;
};
