import sizeOf from 'image-size';
import { cloneDeep } from 'lodash';
import pLimit from 'p-limit';

import { logger } from '../logger';

import { imageRequest } from './request';
import { getWebsite } from './utils';

interface SvgBannerUser {
  slug?: string;
  name?: string | null;
  type?: string;
  image?: string | null;
  website?: string | null;
  twitterHandle?: string | null;
  requestImageUrl?: string | null;
}

interface SvgBannerOptions {
  limit: number;
  collectiveSlug: string;
  width: number;
  height: number;
  avatarHeight?: string | number;
  margin?: string | number;
  buttonImage?: string;
  includeAnonymous?: boolean;
}

const WEBSITE_URL = process.env.WEBSITE_URL;

const svgBannerRequestLimit = pLimit(Number(process.env.SVG_BANNER_REQUEST_CONCURRENCY) || 20);

const getImageUrlForUser = (user: SvgBannerUser, height: number, options: SvgBannerOptions): string | null => {
  if (!user.image && (!user.name || user.name === 'anonymous') && !options.includeAnonymous) {
    return null;
  }

  if (user.type === 'GITHUB_USER') {
    return `${process.env.IMAGES_URL}/github/${user.slug}/avatar/rounded/${height}.png`;
  }

  return `${process.env.IMAGES_URL}/${user.slug}/avatar/rounded/${height}.png`;
};

export function generateSvgBanner(usersList: SvgBannerUser[], options: SvgBannerOptions): Promise<string | void> {
  const { limit, collectiveSlug } = options;

  // `limit` comes from the query string, so it can be fractional or negative
  const count = Math.max(0, Math.floor(Math.min(limit, usersList.length)));

  // usersList might come from LRU-cache and we don't want to modify it. Only the
  // first `count` members are drawn, so `users` and `promises` line up by index.
  const users = cloneDeep(usersList.slice(0, count));

  const imageWidth = options.width;
  const imageHeight = options.height;

  let defaultAvatarHeight = 64;
  let defaultMargin = 5;
  if (users.length > 50) {
    defaultAvatarHeight = 48;
    defaultMargin = 3;
  }
  if (users.length > 150) {
    defaultAvatarHeight = 24;
    defaultMargin = 2;
  }

  const avatarHeight = Number(options.avatarHeight) || defaultAvatarHeight;
  const margin = Number(options.margin) || defaultMargin;

  const promises: Array<Promise<Awaited<ReturnType<typeof imageRequest>> | void>> = [];
  for (let i = 0; i < users.length; i++) {
    const user = users[i];

    // NOTE: we ask everywhere a double size quality for high resolution devices
    user.requestImageUrl = getImageUrlForUser(user, avatarHeight * 2, options);
    if (user.requestImageUrl) {
      promises.push(svgBannerRequestLimit(imageRequest, user.requestImageUrl));
    } else {
      promises.push(Promise.resolve());
    }
  }

  if (options.buttonImage) {
    users.push({
      slug: collectiveSlug,
      website: `${WEBSITE_URL}/${collectiveSlug}#support`,
    });

    promises.push(imageRequest(options.buttonImage));
  }

  let posX = margin;
  let posY = margin;

  return Promise.all(promises)
    .then((responses) => {
      const images = [];
      for (let i = 0; i < responses.length; i++) {
        const user = users[i];
        const response = responses[i];
        if (!user || !response) {
          continue;
        }

        if (response.statusCode !== 200) {
          logger.warn(
            `svgBanner: statusCode=${response.statusCode} for ${user.requestImageUrl} (${user.slug} - ${user.type})`,
          );
          continue;
        }
        const rawImage = response.body;
        if (rawImage.byteLength === 0) {
          logger.warn(`svgBanner: length=0 for ${user.requestImageUrl} (${user.slug} - ${user.type})`);
          continue;
        }

        let avatarWidth;
        try {
          // We make sure the image loaded properly
          const dimensions = sizeOf(rawImage);
          avatarWidth = Math.round((dimensions.width / dimensions.height) * avatarHeight);
        } catch (err) {
          // Otherwise, we skip it
          logger.warn(`svgBanner: invalid image for ${user.requestImageUrl} (${user.slug} - ${user.type})`);
          logger.debug(err);
          continue;
        }

        const contentType = response.headers['content-type'];

        const website = getWebsite(user);
        const base64data = Buffer.from(rawImage).toString('base64');

        if (imageWidth > 0 && posX + avatarWidth + margin > imageWidth) {
          posY += avatarHeight + margin;
          posX = margin;
        }
        const image = `<image x="${posX}" y="${posY}" width="${avatarWidth}" height="${avatarHeight}" xlink:href="data:${contentType};base64,${base64data}"/>`;
        const imageLink = `<a xlink:href="${website.replace(
          /&/g,
          '&amp;',
        )}" class="opencollective-svg" target="_blank" rel="nofollow sponsored" id="${user.slug}">${image}</a>`;
        images.push(imageLink);
        posX += avatarWidth + margin;
      }

      return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${
        imageWidth || posX
      }" height="${imageHeight || posY + avatarHeight + margin}">
        <style>.opencollective-svg { cursor: pointer; }</style>
        ${images.join('\n')}
      </svg>`;
    })
    .catch((err) => {
      logger.error(`svgBanner: ${err.message}`);
      logger.debug(err);
    });
}
