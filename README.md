# Open Collective Images

## Foreword

If you see a step below that could be improved (or is outdated), please update the instructions. We rarely go through this process ourselves, so your fresh pair of eyes and your recent experience with it, makes you the best candidate to improve them for other users. Thank you!

## Development

### Prerequisite

Make sure you have Node.js version 24, the one used in CI and production.

- We recommend using [nvm](https://github.com/creationix/nvm): `nvm install`.

Image processing is done with [sharp](https://sharp.pixelplumbing.com/), which is installed by `npm install` and needs no system library.

### Install

We recommend cloning the repository in a folder dedicated to `opencollective` projects.

```
git clone git@github.com:opencollective/opencollective-images.git opencollective/images
cd opencollective/images
npm install
```

### Environment variables

This project requires an access to the Open Collective API.

By default, it will try to connect to the Open Colllective staging API, **you don't have to change anything**.

If case you want to connect to the Open Collective API running locally:

- clone, install and start [opencollective-api](https://github.com/opencollective/opencollective-api)
- in this project, copy [`.env.local`](.env.local) to `.env` (it sets the public development `OC_SECRET` of the local API).
- set `OC_SECRET` to the same value as the API's `IMAGES_OC_SECRET`: the API only exposes the stored image URLs (`rawImageUrl`, `rawBackgroundImageUrl`) and skips its rate limit for requests carrying that secret in the `oc-secret` header.

### Error tracking (Sentry)

Errors are reported to Sentry when `SENTRY_DSN` is set (never in `test`). The SDK is initialized in
[`src/server/instrument.ts`](src/server/instrument.ts), which must stay the first import of the server.

- `SENTRY_ENVIRONMENT`: defaults to `OC_ENV`
- `SENTRY_TRACES_SAMPLE_RATE`: between `0` and `1`, defaults to `0` (tracing disabled)
- `DEBUG_SENTRY_KEY`: when set, `GET /debug-sentry?key=<key>` throws a test error. Without the right key, the endpoint behaves like an unknown route.

### Start

```
npm run dev
```

## Contributing

Code style? Commit convention? Please check our [Contributing guidelines](CONTRIBUTING.md).

TL;DR: we use [Prettier](https://prettier.io/) and [ESLint](https://eslint.org/), we do like great commit messages and clean Git history.

## Tests

You can run the tests using `npm test`.

## Deployment

To deploy to staging or production, you need to be a core member of the Open Collective team.

The only Heroku buildpack needed is `heroku/nodejs`.

### Staging (heroku)

```
# Before first deployment, configure staging remote
git remote add staging https://git.heroku.com/oc-staging-image-server.git

# Then deploy main with
npm run deploy:staging
```

- URL: https://images-staging.opencollective.com/

### Production (heroku)

```
# Before first deployment, configure production remote
git remote add production https://git.heroku.com/oc-prod-image-server.git

# Then deploy main with
npm run deploy:production
```

- URL: https://images.opencollective.com/
