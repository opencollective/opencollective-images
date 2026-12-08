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

// A red JPEG that libjpeg decodes with a warning ("Invalid SOS parameters for sequential JPEG"),
// as written by some phone cameras: the end of spectral selection (Se) of its scan header is 0 instead of 63
const getJpegWithInvalidSosParameters = async (): Promise<Buffer> => {
  const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 200, g: 30, b: 30 } } })
    .jpeg()
    .toBuffer();
  const scanHeader = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  const scanHeaderLength = jpeg.readUInt16BE(scanHeader + 2);
  jpeg[scanHeader + scanHeaderLength] = 0;
  return jpeg;
};

describe('logo controller', () => {
  // An upstream serving a JPEG decoded with a warning, and bytes that look like an image but can't be decoded
  const upstream = http.createServer(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    if (req.url === '/warning.jpg') {
      return res.end(await getJpegWithInvalidSosParameters());
    }
    res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xde, 0xad]));
  });
  let upstreamUrl: string;

  beforeAll(async () => {
    upstreamUrl = await listen(upstream);
  });

  afterAll(async () => {
    await close(upstream);
  });

  describe('when the image is decoded with a warning', () => {
    test('serves the image, without preventing its caching', async () => {
      const image = await getJpegWithInvalidSosParameters();
      await expect(sharp(image).png().toBuffer()).rejects.toThrow(/Invalid SOS parameters/);

      fetchCollectiveWithCacheMock.mockResolvedValue({
        id: 1,
        type: 'USER',
        name: 'Test',
        image: `${upstreamUrl}/warning.jpg`,
      });
      const res = await getLogo('png', { height: '64' });
      expect(res.status).toEqual(200);
      expect(res.headers['content-type']).toEqual('image/png');
      expect(res.headers['cache-control']).toBeUndefined();
      const { data, info } = await sharp(res.body).raw().toBuffer({ resolveWithObject: true });
      expect(info.height).toEqual(64);
      // The red of the source, not a default logo
      expect([data[0], data[1], data[2]]).toEqual([200, 30, 30]);
    });
  });

  describe('when the image cannot be processed', () => {
    test.each([
      ['COLLECTIVE', 'png', 'image/png'],
      ['FUND', 'jpg', 'image/jpeg'],
      ['ORGANIZATION', 'png', 'image/png'],
      ['USER', 'png', 'image/png'],
      ['VENDOR', 'png', 'image/png'],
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

    test('serves a VENDOR the logo it has without an image', async () => {
      fetchCollectiveWithCacheMock.mockResolvedValue({ id: 3, type: 'VENDOR', name: 'Test', image: null });
      const withoutImage = await getLogo('png', { height: '64' });
      fetchCollectiveWithCacheMock.mockResolvedValue({
        id: 3,
        type: 'VENDOR',
        name: 'Test',
        image: `${upstreamUrl}/broken.jpg`,
      });
      const withBrokenImage = await getLogo('png', { height: '64' });
      expect(withoutImage.status).toEqual(200);
      expect(withBrokenImage.body.equals(withoutImage.body)).toBe(true);
    });
  });
});
