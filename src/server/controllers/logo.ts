import fs from 'fs';
import path from 'path';
import { promisify } from 'util';

import debug from 'debug';
import type { Request, Response } from 'express';
import { get, omit } from 'lodash';
import mime from 'mime-types';
import fetch from 'node-fetch';
import type { FormatEnum } from 'sharp';
import sharp from 'sharp';

import { MAX_AVATAR_HEIGHT } from '../lib/constants';
import { fetchCollectiveWithCache } from '../lib/graphql';
import { normalizeSize } from '../lib/image-size';
import { isRemoteImageUrl, resolveBundledImagePath } from '../lib/static-image';
import { getErrorMessage, getUiAvatarUrl } from '../lib/utils';
import { logger } from '../logger';
import { sendUpstreamErrorStatus } from '../middlewares';

type LogoParams = Record<string, string> & {
  collectiveSlug: string;
  image?: string;
  format?: string;
  height?: string;
  width?: string;
  style?: string;
  hash?: string;
};

type LogoQuery = {
  height?: string;
  width?: string;
  style?: string;
};

type LogoRequest = Request<LogoParams, unknown, unknown, LogoQuery>;

const white = 'white';

const transparent = { r: 0, g: 0, b: 0, alpha: 0 };

const defaultHeight = 128;

const readFile = promisify(fs.readFile);

const staticFolder = path.resolve(__dirname, '..', '..', 'static');

const debugLogo = debug('logo');

const DEFAULT_COLLECTIVE_LOGOS = [
  '/images/default-collective-logo-1.png',
  '/images/default-collective-logo-2.png',
  '/images/default-collective-logo-3.png',
  '/images/default-collective-logo-4.png',
];

const DEFAULT_FUND_LOGOS = [
  '/images/default-fund-logo-1.png',
  '/images/default-fund-logo-2.png',
  '/images/default-fund-logo-3.png',
  '/images/default-fund-logo-4.png',
];

// The V1 schema allows a null id (null % 4 is 0)
const getDefaultAvatar = (collective: { id: number | null }): string => {
  return DEFAULT_COLLECTIVE_LOGOS[(collective.id ?? 0) % 4];
};

const getDefaultFundAvatar = (collective: { id: number | null }): string => {
  return DEFAULT_FUND_LOGOS[(collective.id ?? 0) % 4];
};

// Bundled logo served when the collective's own image can't be processed
const getFallbackImageUrl = (collective: { id: number | null; type?: string | null }): string => {
  switch (collective.type) {
    case 'USER':
      return '/images/default-guest-logo.png';
    case 'ORGANIZATION':
      return '/images/default-organization-logo.png';
    case 'VENDOR':
      return '/images/vendor.svg';
    case 'FUND':
      return getDefaultFundAvatar(collective);
    default:
      return getDefaultAvatar(collective);
  }
};

// Some cameras (Samsung phones among them) write JPEGs that libjpeg decodes with a warning
// ("Invalid SOS parameters for sequential JPEG"). Sharp fails on warnings by default: only fail on errors.
const sharpOptions = { failOn: 'error' as const };

const resizeImage = async (
  image: Buffer,
  { format, height, width, style }: { format?: string; height: number; width?: number; style?: string },
): Promise<Buffer> => {
  let sharpImage;
  if (style === 'rounded') {
    const roundedCorners = Buffer.from(
      `<svg><rect x="0" y="0" width="${height}" height="${height}" rx="${height}" ry="${height}"/></svg>`,
    );
    sharpImage = sharp(image, sharpOptions)
      .resize(height, height)
      // about "composite"
      // https://sharp.pixelplumbing.com/en/stable/api-composite/
      .composite([
        {
          input: roundedCorners,
          // about "dest-in"
          // https://libvips.github.io/libvips/API/current/libvips-conversion.html#VipsBlendMode
          // the second (input) object is removed completely
          // the first (original) is only drawn where the second was
          blend: 'dest-in',
        },
      ]);
  } else {
    sharpImage = sharp(image, sharpOptions).resize(width, height, { fit: 'contain', background: transparent });
  }

  if (format === 'jpg') {
    // We have to do this special treatment to avoid having a default black background
    const imageWithTransparency = await sharpImage.toFormat('png').toBuffer();
    return sharp(imageWithTransparency).flatten({ background: white }).jpeg().toBuffer();
  } else {
    // sharp accepts the `jpg` alias at runtime, but its types only declare `jpeg`
    return sharpImage.toFormat(format as keyof FormatEnum).toBuffer();
  }
};

const getCollectiveImageUrl = async (
  collectiveSlug: string,
  { height, hash }: { height?: number; hash?: string } = {},
): Promise<{ imageUrl?: string; fallbackImageUrl: string }> => {
  const collective = await fetchCollectiveWithCache(collectiveSlug, { hash });
  const fallbackImageUrl = getFallbackImageUrl(collective);
  const imageUrl = getImageUrl(collective, { height });
  return { imageUrl, fallbackImageUrl };
};

const getImageUrl = (
  collective: Awaited<ReturnType<typeof fetchCollectiveWithCache>>,
  { height }: { height?: number },
): string | undefined => {
  // Handle guest & incognito
  if (collective.type === 'USER') {
    if (!collective.name || collective.name === 'anonymous') {
      return '/images/anonymous-logo-square.png';
    } else if (collective.isGuest && collective.name === 'Guest') {
      return '/images/default-guest-logo.png';
    }
  }

  if (collective.image) {
    return collective.image;
  }

  const type = collective.type ?? '';

  if (['EVENT', 'PROJECT'].includes(type)) {
    const parentCollectiveImage = get(collective, 'parentCollective.image');
    if (parentCollectiveImage) {
      return parentCollectiveImage;
    }
  }

  // A user without a name returned the anonymous logo above
  if (collective.type === 'USER' && collective.name) {
    return getUiAvatarUrl(collective.name, height || defaultHeight, false);
  }

  if (collective.type === 'ORGANIZATION') {
    if (collective.name) {
      return getUiAvatarUrl(collective.name, height || defaultHeight, false, '4E5052', 'F0F1F2', 1);
    } else {
      return '/images/default-organization-logo.png';
    }
  }
  if (collective.type === 'VENDOR') {
    return '/images/vendor.svg';
  }

  if (collective.type === 'FUND') {
    return getDefaultFundAvatar(collective);
  }

  if (['COLLECTIVE', 'FUND', 'EVENT', 'PROJECT'].includes(type)) {
    return getDefaultAvatar(collective);
  }
};

export default async function logo(req: LogoRequest, res: Response): Promise<Response | void> {
  const collectiveSlug = req.params.collectiveSlug;

  debugLogo(
    `generating ${collectiveSlug} (collective): ${JSON.stringify(omit(req.params, ['collectiveSlug', 'image']))}`,
  );

  const format = req.params.format;

  const height = get(req.query, 'height', get(req.params, 'height'));
  const width = get(req.query, 'width', get(req.params, 'width'));
  const style = get(req.query, 'style', get(req.params, 'style'));

  const params: { height?: number; width?: number } = {};

  if (Number(height)) {
    params['height'] = Number(height);
    params.height = normalizeSize(params.height, MAX_AVATAR_HEIGHT);
  }

  if (Number(width)) {
    params['width'] = Number(width);
    params.width = normalizeSize(params.width, MAX_AVATAR_HEIGHT);
  }

  let imageUrl, fallbackImageUrl;
  try {
    if (collectiveSlug) {
      ({ imageUrl, fallbackImageUrl } = await getCollectiveImageUrl(collectiveSlug, {
        height: params.height || defaultHeight,
        hash: req.params.hash,
      }));
    }
  } catch (err) {
    if (!getErrorMessage(err).match(/No collective found/)) {
      logger.error(`logo: ${getErrorMessage(err)}`);
    }
  }
  if (!imageUrl) {
    return res.status(404).send('Not found');
  }

  switch (format) {
    default:
      try {
        const height = params.height || defaultHeight;
        const width = params.width;

        let image;
        if (isRemoteImageUrl(imageUrl)) {
          debugLogo(`fetching ${imageUrl}`);
          const response = await fetch(imageUrl);
          if (!response.ok) {
            if (response.status === 404) {
              logger.info(`logo: not found ${imageUrl} (status=${response.status} ${response.statusText})`);
            } else {
              logger.error(`logo: error processing ${imageUrl} (status=${response.status} ${response.statusText})`);
            }
            return sendUpstreamErrorStatus(res, response.status);
          }
          image = await response.buffer();
          if (image.byteLength === 0) {
            logger.error(`logo: error processing ${imageUrl} (Invalid Image)`);
            return res.status(400).send('Invalid Image');
          }
        } else {
          const bundledPath = resolveBundledImagePath(imageUrl, staticFolder);
          if (!bundledPath) {
            logger.error(`logo: invalid bundled image path for ${collectiveSlug}`);
            return res.status(400).send('Invalid image URL');
          }
          image = await readFile(bundledPath);
        }

        const finalImageBuffer = await resizeImage(image, { format, height, width, style });
        res.set('Content-Type', mime.lookup(format ?? '') as string).send(finalImageBuffer);
      } catch (err) {
        logger.error(`logo: error processing ${imageUrl} (${getErrorMessage(err)})`);
        res.set('Cache-Control', 'no-store');
        // Serve a default logo rather than an error
        const bundledPath = fallbackImageUrl && resolveBundledImagePath(fallbackImageUrl, staticFolder);
        if (bundledPath) {
          try {
            const fallbackImage = await resizeImage(await readFile(bundledPath), {
              format,
              height: params.height || defaultHeight,
              width: params.width,
              style,
            });
            return res.set('Content-Type', mime.lookup(format ?? '') as string).send(fallbackImage);
          } catch (fallbackErr) {
            logger.error(`logo: error processing fallback ${fallbackImageUrl} (${getErrorMessage(fallbackErr)})`);
          }
        }
        return res.status(500).send('Internal Server Error');
      }

      break;
  }
}
