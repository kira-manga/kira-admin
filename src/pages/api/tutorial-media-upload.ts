import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { timingSafeEqual } from 'node:crypto';
import { Transform } from 'node:stream';
import { TLSSocket } from 'node:tls';

import type { NextApiRequest, NextApiResponse } from 'next';

import { adminOrigin, backendUrl } from '@/lib/server-config';
import { readAdminSession, SessionBoundaryError } from '@/lib/server-session';
import { sessionGenerationHeader } from '@/lib/session-contract';

const maxRequestBytes = 5 * 1024 * 1024;
const maxResponseBytes = 64 * 1024;
const upstreamTimeoutMs = 55_000;
const multipartBoundaryPattern = /^multipart\/form-data\s*;\s*boundary=(?:"[^"\r\n]{1,70}"|[^\s;,"]{1,70})(?:\s*;.*)?$/i;

export const config = {
  api: {
    bodyParser: false,
  },
};

export default function handler(request: NextApiRequest, response: NextApiResponse) {
  response.setHeader('Cache-Control', 'no-store, no-transform');
  response.setHeader('X-Content-Type-Options', 'nosniff');

  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    response.status(405).json({ detail: 'Method not allowed.' });
    return;
  }

  const host = request.headers.host;
  const protocol = request.socket instanceof TLSSocket ? 'https' : 'http';
  const expectedOrigin = adminOrigin || (process.env.NODE_ENV !== 'production' && host ? `${protocol}://${host}` : '');
  const origin = request.headers.origin;
  if (
    !origin || !expectedOrigin || origin !== expectedOrigin ||
    request.headers['sec-fetch-site'] === 'cross-site'
  ) {
    response.status(403).json({ detail: 'Invalid cross-site request token.' });
    return;
  }

  let session;
  try {
    const headers = new Headers();
    // Keep duplicate-valued fields ambiguous instead of trusting the Pages cookie map.
    for (const name of ['cookie', sessionGenerationHeader.toLowerCase()]) {
      const value = request.headers[name];
      if (Array.isArray(value)) value.forEach((part) => headers.append(name, part));
      else if (value !== undefined) headers.set(name, value);
    }
    session = readAdminSession(headers);
  } catch (error) {
    const status = error instanceof SessionBoundaryError ? error.status : 503;
    if (status === 401) {
      response.setHeader('WWW-Authenticate', 'KiraSession realm="kira-admin-bff"');
    }
    response.status(status).json({
      detail: error instanceof SessionBoundaryError ? error.message : 'Admin authentication is temporarily unavailable.',
    });
    return;
  }
  const suppliedCsrf = request.headers['x-kira-csrf'];
  if (typeof suppliedCsrf !== 'string' || !constantTimeEqual(session.csrfToken, suppliedCsrf)) {
    response.status(403).json({ detail: 'Invalid cross-site request token.' });
    return;
  }

  if (request.headers['transfer-encoding'] !== undefined) {
    response.status(400).json({ detail: 'Transfer-Encoding is not supported for media uploads.' });
    return;
  }

  const contentEncoding = request.headers['content-encoding'];
  if (contentEncoding !== undefined && (typeof contentEncoding !== 'string' || contentEncoding.trim().toLowerCase() !== 'identity')) {
    response.status(415).json({ detail: 'Encoded media uploads are not supported.' });
    return;
  }

  const contentType = request.headers['content-type'];
  if (
    typeof contentType !== 'string'
    || contentType.length > 256
    || /[^\x20-\x7e]/.test(contentType)
    || !multipartBoundaryPattern.test(contentType)
  ) {
    response.status(415).json({ detail: 'A multipart media upload is required.' });
    return;
  }

  const rawContentLength = request.headers['content-length'];
  if (typeof rawContentLength !== 'string' || !/^[1-9][0-9]{0,7}$/.test(rawContentLength)) {
    response.status(411).json({ detail: 'A valid Content-Length header is required.' });
    return;
  }
  const contentLength = Number(rawContentLength);
  if (contentLength > maxRequestBytes) {
    response.status(413).json({ detail: 'Tutorial media requests must not exceed 5 MiB.' });
    return;
  }

  return new Promise<void>((resolve) => {
    const upstreamUrl = new URL(`${backendUrl}/api/v1/admin/tutorial-media`);
    const transport = upstreamUrl.protocol === 'https:' ? httpsRequest : httpRequest;
    let timedOut = false;
    let finished = false;
    let requestEnded = false;
    let wallTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (wallTimer !== undefined) {
        clearTimeout(wallTimer);
        wallTimer = undefined;
      }
      resolve();
    };
    const failResponse = (status: number, detail: string) => {
      if (finished) return;
      if (response.headersSent || response.writableEnded) {
        response.destroy();
        finish();
        return;
      }
      response.status(status).json({ detail });
      finish();
    };
    response.once('finish', finish);
    response.once('error', finish);

    const upstreamRequest = transport(upstreamUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json, application/problem+json',
        Authorization: `Bearer ${session.token}`,
        'Content-Type': contentType,
        'Content-Length': contentLength,
      },
    }, (upstreamResponse) => {
      const statusCode = upstreamResponse.statusCode ?? 502;
      if (statusCode >= 300 && statusCode < 400) {
        upstreamResponse.resume();
        upstreamResponse.destroy();
        failResponse(502, 'Unexpected upstream redirect.');
        return;
      }

      const rawRespType = upstreamResponse.headers['content-type'];
      const respMediaType = typeof rawRespType === 'string' ? rawRespType.split(';', 1)[0].trim().toLowerCase() : '';
      const isJson = respMediaType === 'application/json' || respMediaType === 'application/problem+json';
      if (statusCode !== 204 && !isJson) {
        upstreamResponse.resume();
        upstreamResponse.destroy();
        failResponse(502, 'The production API returned an unsupported response type.');
        return;
      }

      const chunks: Buffer[] = [];
      let responseBytes = 0;
      let oversizedResponse = false;

      upstreamResponse.on('data', (chunk: Buffer) => {
        if (oversizedResponse || finished) return;
        responseBytes += chunk.byteLength;
        if (responseBytes > maxResponseBytes) {
          oversizedResponse = true;
          upstreamResponse.destroy();
          failResponse(502, 'The production API returned an oversized response.');
          return;
        }
        chunks.push(chunk);
      });
      upstreamResponse.on('error', () => {
        if (!oversizedResponse) failResponse(502, 'The production API response stream failed.');
      });
      upstreamResponse.on('end', () => {
        if (oversizedResponse || finished) return;
        response.statusCode = statusCode;
        if (statusCode !== 204 && typeof rawRespType === 'string') {
          response.setHeader('content-type', rawRespType);
        }
        const requestId = upstreamResponse.headers['x-request-id'];
        if (typeof requestId === 'string' && requestId.length <= 128 && !/[^\x20-\x7e]/.test(requestId)) {
          response.setHeader('x-request-id', requestId);
        }
        const retryAfter = upstreamResponse.headers['retry-after'];
        if ((statusCode === 429 || statusCode === 503) && typeof retryAfter === 'string' && /^[0-9]{1,6}$/.test(retryAfter)) {
          response.setHeader('retry-after', retryAfter);
        }
        if (statusCode === 204) {
          response.end();
          return;
        }
        const bodyBuffer = Buffer.concat(chunks, responseBytes);
        response.setHeader('content-length', bodyBuffer.byteLength);
        response.end(bodyBuffer);
      });
    });

    let uploadedBytes = 0;
    let exceededBodyLimit = false;
    const meter = new Transform({
      transform(chunk: Buffer, _, callback) {
        uploadedBytes += chunk.byteLength;
        if (uploadedBytes > maxRequestBytes) {
          exceededBodyLimit = true;
          upstreamRequest.destroy();
          request.unpipe(meter);
          failResponse(413, 'Tutorial media requests must not exceed 5 MiB.');
          callback(new Error('Upload exceeded maximum allowed size.'));
          return;
        }
        callback(null, chunk);
      },
    });
    meter.on('error', () => {
      upstreamRequest.destroy();
      if (!exceededBodyLimit) failResponse(400, 'The upload stream was interrupted.');
    });

    response.once('close', () => {
      if (!response.writableFinished) {
        meter.destroy();
        upstreamRequest.destroy();
      }
      finish();
    });

    wallTimer = setTimeout(() => {
      timedOut = true;
      meter.destroy();
      upstreamRequest.destroy(new Error('Production API upload timed out.'));
      failResponse(504, 'The production API timed out while processing the upload.');
    }, upstreamTimeoutMs);

    upstreamRequest.setTimeout(upstreamTimeoutMs, () => {
      timedOut = true;
      meter.destroy();
      upstreamRequest.destroy(new Error('Production API upload timed out.'));
    });
    upstreamRequest.on('error', () => {
      if (exceededBodyLimit) return;
      failResponse(
        timedOut ? 504 : 502,
        timedOut ? 'The production API timed out while processing the upload.' : 'The production API could not be reached.',
      );
    });
    request.on('end', () => {
      requestEnded = true;
    });
    request.on('aborted', () => {
      meter.destroy();
      upstreamRequest.destroy();
      finish();
    });
    request.on('error', () => {
      meter.destroy();
      upstreamRequest.destroy();
      failResponse(400, 'The upload stream was interrupted.');
    });
    request.on('close', () => {
      if (!request.complete && !requestEnded) {
        meter.destroy();
        upstreamRequest.destroy();
        finish();
      }
    });
    request.pipe(meter).pipe(upstreamRequest);
  });
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
