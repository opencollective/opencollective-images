import banner from '../../src/server/controllers/banner';
import { fetchMembersWithCache } from '../../src/server/lib/graphql';
import { generateSvgBanner } from '../../src/server/lib/svg-banner';

type BannerRequest = Parameters<typeof banner>[0];
type BannerResponse = Parameters<typeof banner>[1];

jest.mock('../../src/server/lib/graphql', () => ({
  fetchMembersWithCache: jest.fn(),
}));

jest.mock('../../src/server/lib/svg-banner', () => ({
  generateSvgBanner: jest.fn(),
}));

describe('banner controller', () => {
  const buildRequest = () =>
    ({ params: { collectiveSlug: 'example', backerType: 'backers' }, query: {} }) as unknown as BannerRequest;
  const buildResponse = () =>
    ({ setHeader: jest.fn(), send: jest.fn(), status: jest.fn().mockReturnThis() }) as unknown as BannerResponse;

  beforeEach(() => {
    jest.clearAllMocks();
    (fetchMembersWithCache as jest.Mock).mockResolvedValue([]);
  });

  test('sends the generated banner', async () => {
    (generateSvgBanner as jest.Mock).mockResolvedValue('<svg></svg>');
    const res = buildResponse();

    await banner(buildRequest(), res);

    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/svg+xml;charset=utf-8');
    expect(res.send).toHaveBeenCalledWith('<svg></svg>');
  });

  test('rejects when the banner cannot be generated, so Express reports it instead of caching an empty banner', async () => {
    const error = new Error('socket hang up');
    (generateSvgBanner as jest.Mock).mockRejectedValue(error);
    const res = buildResponse();

    await expect(banner(buildRequest(), res)).rejects.toBe(error);
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
  });
});
