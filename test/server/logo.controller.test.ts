import http from 'http';

import type { AddressInfo } from 'net';
import sharp from 'sharp';

import logo from '../../src/server/controllers/logo';

jest.mock('../../src/server/lib/graphql', () => ({
  fetchCollectiveWithCache: jest.fn(),
}));

const fetchCollectiveWithCacheMock = jest.requireMock('../../src/server/lib/graphql').fetchCollectiveWithCache;

type LogoRequest = Parameters<typeof logo>[0];
type LogoResponse = Parameters<typeof logo>[1];

const listen = (server: http.Server): Promise<string> =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });

const close = (server: http.Server): Promise<unknown> => new Promise((resolve) => server.close(resolve));

// Calls the controller with the response methods it uses, and returns what it answered
const getLogo = async (
  format: string,
  query: LogoRequest['query'] = {},
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> => {
  const answer = { status: 200, headers: {} as Record<string, string>, body: Buffer.alloc(0) };
  const res = {
    set: (name: string, value: string) => {
      answer.headers[name.toLowerCase()] = value;
      return res;
    },
    status: (status: number) => {
      answer.status = status;
      return res;
    },
    send: (body: Buffer | string) => {
      answer.body = Buffer.from(body);
      return res;
    },
  };
  const req = { params: { collectiveSlug: 'example', format }, query };
  await logo(req as LogoRequest, res as unknown as LogoResponse);
  return answer;
};

describe('logo controller', () => {
  // An upstream serving bytes that look like an image but can't be decoded
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xde, 0xad]));
  });
  let upstreamUrl: string;

  beforeAll(async () => {
    upstreamUrl = await listen(upstream);
  });

  afterAll(async () => {
    await close(upstream);
  });

  describe('when the image cannot be processed', () => {
    test.each([
      ['COLLECTIVE', 'png', 'image/png'],
      ['FUND', 'jpg', 'image/jpeg'],
      ['ORGANIZATION', 'png', 'image/png'],
      ['USER', 'png', 'image/png'],
    ])('serves a default logo for a %s (%s)', async (type, format, contentType) => {
      fetchCollectiveWithCacheMock.mockResolvedValue({ id: 1, type, name: 'Test', image: `${upstreamUrl}/broken.jpg` });
      const res = await getLogo(format, { height: '64' });
      expect(res.status).toEqual(200);
      expect(res.headers['content-type']).toEqual(contentType);
      expect(res.headers['cache-control']).toEqual('no-store');
      const metadata = await sharp(res.body).metadata();
      expect(metadata.height).toEqual(64);
    });

    test('serves a rounded default logo', async () => {
      fetchCollectiveWithCacheMock.mockResolvedValue({ id: 2, type: 'COLLECTIVE', image: `${upstreamUrl}/broken.jpg` });
      const res = await getLogo('png', { height: '32', style: 'rounded' });
      expect(res.status).toEqual(200);
      const metadata = await sharp(res.body).metadata();
      expect(metadata.width).toEqual(32);
      expect(metadata.height).toEqual(32);
    });

  });
});
