import debug from 'debug';
import gql from 'graphql-tag';
import { pick } from 'lodash';

import type { CollectiveForImagesQuery } from '../../graphql/types/v2/graphql';

import { fetchBackerCounts, fetchBackers, fetchTierBackers, fetchTierContributorsCount, type Member } from './backers';
import cache from './cache';
import { graphqlRequest } from './graphql-client';
import { md5, queryString, randomInteger, sleep } from './utils';

const oneDayInSeconds = 24 * 60 * 60;

const thirtyMinutesInSeconds = 30 * 60;

const oneMinuteInSeconds = 60;

const debugGraphql = debug('graphql');

interface Collective {
  id: number;
  name: string | null;
  type: string;
  image: string | null;
  backgroundImage: string | null;
  isGuest: boolean;
  parentCollective: { id: number; image: string | null; backgroundImage: string | null } | null;
}

interface MembersStats {
  name: string;
  count: number;
  slug?: string;
}

type MembersStatsParams = {
  collectiveSlug: string;
  backerType?: string;
  tierSlug?: string;
};

type MembersParams = {
  collectiveSlug: string;
  tierSlug?: string | string[];
  backerType?: string;
  isActive?: boolean;
};

/*
Used by:
  - logo.js: requires `type`, `name` and `image`
  - background.js: requires `backgroundImage`
*/
export async function fetchCollective(collectiveSlug: string): Promise<Collective> {
  // `rawImageUrl` and `rawBackgroundImageUrl` are only readable by this service (verified with `oc-secret`)
  const query = gql /* GraphQL */ `
    query CollectiveForImages($collectiveSlug: String) {
      account(slug: $collectiveSlug, throwIfMissing: false) {
        legacyId
        name
        type
        rawImageUrl
        rawBackgroundImageUrl
        ... on Individual {
          isGuest
        }
        ... on AccountWithParent {
          parent {
            legacyId
            rawImageUrl
            rawBackgroundImageUrl
          }
        }
      }
    }
  `;

  const { data, errors } = await graphqlRequest<CollectiveForImagesQuery>(query, { collectiveSlug });
  if (errors?.length) {
    throw new Error(errors[0].message);
  }
  // Same message as the API's error for unknown collectives, matched by the controllers to return a 404
  const account = data.account;
  if (!account) {
    throw new Error('No collective found');
  }

  // Keeps the shape the controllers expect: the v1 `USER` type is `INDIVIDUAL` in v2
  const parent = 'parent' in account ? account.parent : null;
  return {
    id: account.legacyId,
    name: account.name,
    type: account.type === 'INDIVIDUAL' ? 'USER' : account.type,
    image: account.rawImageUrl,
    backgroundImage: account.rawBackgroundImageUrl,
    isGuest: 'isGuest' in account ? account.isGuest : false,
    parentCollective: parent
      ? { id: parent.legacyId, image: parent.rawImageUrl, backgroundImage: parent.rawBackgroundImageUrl }
      : null,
  };
}

export async function fetchCollectiveWithCache(
  collectiveSlug: string,
  options: { hash?: string } = {},
): Promise<Collective> {
  let cacheKey: string;
  if (options.hash) {
    cacheKey = `collective_v3_${collectiveSlug}_${options.hash}`;
  } else {
    cacheKey = `collective_v3_${collectiveSlug}`;
  }
  let collective = await cache.get<Collective>(cacheKey);
  if (!collective) {
    collective = await fetchCollective(collectiveSlug);
    cache.set(cacheKey, collective, oneDayInSeconds + randomInteger(3600));
  }
  return collective;
}

export async function fetchMembersStats(variables: MembersStatsParams): Promise<MembersStats> {
  const { backerType, tierSlug } = variables;
  if (backerType) {
    const counts = await fetchBackerCounts(variables.collectiveSlug);
    if (backerType.match(/sponsor/i) || backerType.match(/organization/i)) {
      return { name: backerType, count: counts.organizations };
    } else if (backerType.match(/backer/i) || backerType.match(/individual/i)) {
      return { name: backerType, count: counts.individuals };
    }
    return { name: 'financial contributors', count: counts.all };
  } else if (tierSlug) {
    return fetchTierContributorsCount(variables.collectiveSlug, tierSlug);
  }
  throw new Error('Either backerType or tierSlug is required');
}

export async function fetchMembersStatsWithCache(params: MembersStatsParams): Promise<MembersStats> {
  const cacheKey = `members_stats_${md5(queryString.stringify(params))}`;
  let stats = await cache.get<MembersStats>(cacheKey);
  if (!stats) {
    stats = await fetchMembersStats(params);
    cache.set(cacheKey, stats, thirtyMinutesInSeconds + randomInteger(300));
  }
  return stats;
}

/*
Used by:
  - avatar.js: requires `type`, `name`, `image` and `slug`
  - website.js: requires `website`, `twitterHandle` and `slug`
  - banner.js: requires `type`, `name`, `image`, `website` and `slug` (generateSvgBanner)
*/
export async function fetchMembers({
  collectiveSlug,
  tierSlug,
  backerType,
  isActive,
}: MembersParams): Promise<Member[]> {
  // Optimize some 404s that are heavily sent
  if (
    [
      'algorithmvisualizer',
      'angular-universal-pwa',
      'hexo-helper-live2d',
      'imagesharp',
      'jquery-adaptive-backgrounds',
      'live2d-widgetjs',
      'lottie-web',
      'material-ui',
      'ory-hydra',
      'p3x-onenote',
      'p3x-redis-ui',
      'postwoman',
      'react-native-camera-mlkit',
      'react-native-iap',
      'reakit',
      'uform',
      'vsc-material-theme',
      'WeChatTweak-macOS',
      'xdanangelxoqenpm',
    ].includes(collectiveSlug)
  ) {
    throw new Error('Collective not found.');
  }

  // The largest accounts stay skipped: `opencollective` (75k+ backers) exhausted the API memory with the v1
  // queries, `ofitech` likewise. Backer types are paginated now, but five pages of `opencollective` take
  // about 20 seconds: to be lifted separately.
  if (['ofitech', 'opencollective'].includes(collectiveSlug)) {
    throw new Error('Collective not found.');
  }

  // Backer types: GraphQL v2, paginated (see backers.ts)
  if (backerType) {
    return fetchBackers({ collectiveSlug, backerType, isActive });
  }

  // Tiers: GraphQL v2 too, at most MAX_BACKERS orders per tier (see backers.ts)
  if (!tierSlug) {
    return [];
  }
  const tierSlugs = typeof tierSlug === 'string' ? tierSlug.split(',') : tierSlug;
  return fetchTierBackers({ collectiveSlug, tierSlugs, isActive });
}

export async function fetchMembersWithCache(params: MembersParams): Promise<Member[]> {
  params = pick(params, ['collectiveSlug', 'tierSlug', 'backerType', 'isActive']);
  const cacheKey = `users_${md5(queryString.stringify(params))}`;
  const cacheKeyFetching = `${cacheKey}_fetching`;
  let users = await cache.get<Member[]>(cacheKey);
  if (!users) {
    debugGraphql(`fetchMembersWithCache ${params.collectiveSlug} ${cacheKey} miss`);
    let fetching = await cache.has(cacheKeyFetching);
    if (fetching) {
      while (fetching) {
        debugGraphql(`fetchMembersWithCache ${params.collectiveSlug} ${cacheKey} waiting`);
        await sleep(100);
        fetching = await cache.has(cacheKeyFetching);
      }
      debugGraphql(`fetchMembersWithCache ${params.collectiveSlug} ${cacheKey} available`);
      users = await cache.get<Member[]>(cacheKey);
    }
    if (!users) {
      debugGraphql(`fetchMembersWithCache ${params.collectiveSlug} ${cacheKey} fetching`);
      cache.set(cacheKeyFetching, true, oneMinuteInSeconds);
      try {
        users = await fetchMembers(params);
        cache.set(cacheKey, users, thirtyMinutesInSeconds + randomInteger(300));
        debugGraphql(`fetchMembersWithCache ${params.collectiveSlug} ${cacheKey} set`);
        cache.delete(cacheKeyFetching);
      } catch (e) {
        cache.delete(cacheKeyFetching);
        throw e;
      }
    }
  } else {
    debugGraphql(`fetchMembersWithCache ${params.collectiveSlug} ${cacheKey} hit`);
  }
  return users;
}
