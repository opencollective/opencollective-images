import { fetchBackers, fetchTierBackers } from '../../src/server/lib/backers';
import { fetchCollective, fetchMembersStats } from '../../src/server/lib/graphql';

// The GraphQL schemas mark most fields as nullable. These tests check what the fetchers do when they actually get
// null values from the API.
jest.mock('../../src/server/lib/graphql-client', () => ({
  graphqlRequest: jest.fn(),
}));

const graphqlRequestMock = jest.requireMock('../../src/server/lib/graphql-client').graphqlRequest;

const respond = (data: unknown) => graphqlRequestMock.mockResolvedValueOnce({ data });

const account = (slug: string) => ({
  slug,
  name: slug,
  type: 'INDIVIDUAL',
  imageUrl: null,
  website: null,
  twitterHandle: null,
});

describe('null results', () => {
  beforeEach(() => {
    graphqlRequestMock.mockReset();
  });

  describe('fetchCollective', () => {
    test('throws the "No collective found" error the controllers turn into a 404', async () => {
      respond({ Collective: null });
      await expect(fetchCollective('unknown')).rejects.toThrow('No collective found');
    });
  });

  describe('fetchMembersStats', () => {
    test('throws "No collective found" for an unknown collective', async () => {
      respond({ account: null });
      await expect(fetchMembersStats({ collectiveSlug: 'unknown', backerType: 'backers' })).rejects.toThrow(
        'No collective found',
      );

      // Matched by the badge controller's /not found/ to return a 404
      respond({ account: null });
      await expect(fetchMembersStats({ collectiveSlug: 'unknown', tierSlug: 'gold' })).rejects.toThrow(
        'Collective not found',
      );
    });

    test('counts 0 backers when the account has no contributor stats', async () => {
      respond({ account: { id: '1' } });
      expect(await fetchMembersStats({ collectiveSlug: 'babel', backerType: 'sponsors' })).toEqual({
        name: 'sponsors',
        count: 0,
      });
    });

    test('maps the v2 distinct contributor counts to the backer types, as v1 stats.backers', async () => {
      const counts = { id: '1', all: 1262, individuals: 1013, organizations: 227 };
      const expected = [
        ['sponsors', { name: 'sponsors', count: 227 }],
        ['organizations', { name: 'organizations', count: 227 }],
        ['backers', { name: 'backers', count: 1013 }],
        ['individuals', { name: 'individuals', count: 1013 }],
        ['all', { name: 'financial contributors', count: 1262 }],
      ] as const;
      for (const [backerType, result] of expected) {
        respond({ account: counts });
        expect(await fetchMembersStats({ collectiveSlug: 'babel', backerType })).toEqual(result);
      }
      const [, variables, options] = graphqlRequestMock.mock.calls[0];
      expect(variables).toEqual({ slug: 'babel' });
      expect(options).toEqual({ version: 'v2' });
    });

    test('reads the v2 contributors count of a tier, found by slug in the account tiers', async () => {
      respond({
        account: {
          id: '1',
          tiers: {
            nodes: [
              { id: 't1', slug: 'silver', name: 'Silver', frequency: 'MONTHLY' },
              { id: 't2', slug: 'gold', name: 'Gold', frequency: 'MONTHLY' },
            ],
          },
        },
      });
      respond({ tier: { id: 't2', stats: { id: 's2', contributorsCount: 12 } } });
      expect(await fetchMembersStats({ collectiveSlug: 'babel', tierSlug: 'gold' })).toEqual({
        count: 12,
        slug: 'gold',
        name: 'Gold',
      });
      const [, tierVariables, options] = graphqlRequestMock.mock.calls[1];
      expect(tierVariables).toEqual({ tierId: 't2' });
      expect(options).toEqual({ version: 'v2' });
    });

    test('throws "Tier not found" without tiers, and counts 0 for null tier stats', async () => {
      respond({ account: { id: '1', tiers: { nodes: [] } } });
      await expect(fetchMembersStats({ collectiveSlug: 'babel', tierSlug: 'gold' })).rejects.toThrow('Tier not found');

      respond({ account: { id: '1', tiers: null } });
      await expect(fetchMembersStats({ collectiveSlug: 'babel', tierSlug: 'gold' })).rejects.toThrow('Tier not found');

      respond({
        account: { id: '1', tiers: { nodes: [null, { id: 't2', slug: 'gold', name: 'Gold', frequency: 'ONETIME' }] } },
      });
      respond({ tier: { id: 't2', stats: null } });
      expect(await fetchMembersStats({ collectiveSlug: 'babel', tierSlug: 'gold' })).toMatchObject({ count: 0 });
    });
  });

  describe('fetchBackers', () => {
    test('ignores null rows and a null total', async () => {
      respond({
        account: {
          id: '1',
          members: {
            totalCount: null,
            nodes: [null, { id: 'm1', isActive: true, tier: null, account: account('jane') }],
          },
        },
      });
      const members = await fetchBackers({ collectiveSlug: 'babel', backerType: 'backers' });
      expect(members.map((member) => member.slug)).toEqual(['jane']);
      expect(graphqlRequestMock).toHaveBeenCalledTimes(1);
    });

    test('handles null member rows', async () => {
      respond({ account: { id: '1', members: { totalCount: null, nodes: null } } });
      expect(await fetchBackers({ collectiveSlug: 'babel', backerType: 'backers' })).toEqual([]);
    });
  });

  describe('fetchTierBackers', () => {
    test('ignores null tiers and orders', async () => {
      respond({ account: { id: '1', tiers: { nodes: [null, { id: 't1', slug: 'gold', frequency: 'ONETIME' }] } } });
      respond({
        tier: {
          id: 't1',
          orders: {
            totalCount: null,
            nodes: [
              null,
              {
                createdAt: '2026-01-01T00:00:00Z',
                processedAt: '2026-01-01T00:00:00Z',
                lastChargedAt: null,
                fromAccount: account('jane'),
              },
            ],
          },
        },
      });
      const members = await fetchTierBackers({ collectiveSlug: 'babel', tierSlugs: ['gold'] });
      expect(members.map((member) => member.slug)).toEqual(['jane']);
    });

    test('handles an account without tiers', async () => {
      respond({ account: { id: '1' } });
      expect(await fetchTierBackers({ collectiveSlug: 'babel', tierSlugs: ['gold'] })).toEqual([]);
    });
  });
});
