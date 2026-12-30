import {
  Controller,
  Get,
  Header,
  Headers,
  Res,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import type { Response } from 'express';
import { PublicShareRoute } from './read-access.guard';

export const appSharePath = 'share';
export const assetLinksPath = '.well-known/assetlinks.json';
export const appleAppSiteAssociationPath = '.well-known/apple-app-site-association';
export const sharePreviewPath = 'share-preview.png';

const androidPackage = 'com.silsilah';
const iosBundleId = 'com.baniasrori.silsilah';
const appleTeamIdPattern = /^[A-Z0-9]{10}$/;
const playStoreUrl = `https://play.google.com/store/apps/details?id=${androidPackage}`;
// TODO: temporary, the id of another app so the link can be tried. Replace it with the id of
// Bani Asrori once the app is in App Store Connect.
const appStoreUrl = 'https://apps.apple.com/us/app/dzikir-app-digital-tasbih/id1638489103';
const shareOrigin = 'https://asrori.vercel.app';
const shareDescription =
  'Download Bani Asrori apps untuk melihat silsilah bani asrori 5 generasi';
const fingerprintPattern = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

type SharePlatform = 'android' | 'ios' | 'other';

const redirectScript = (url: string) => `window.location.replace(${JSON.stringify(url)});`;
const shareRedirectScripts: Partial<Record<SharePlatform, string>> = {
  android: redirectScript(playStoreUrl),
  ios: redirectScript(appStoreUrl),
};
const scriptHash = (script: string) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`;
/** What the share page allows to run: the redirect to a store, one for each platform. */
export const shareRedirectScriptHashes = Object.values(shareRedirectScripts).map(scriptHash);

// iPadOS Safari reports itself as a Mac, so an iPad gets the page with both stores.
const sharePlatform = (userAgent: string | undefined): SharePlatform => {
  if (/\bAndroid\b/i.test(userAgent ?? '')) return 'android';
  if (/\b(iPhone|iPad|iPod)\b/.test(userAgent ?? '')) return 'ios';
  return 'other';
};

const storeLinks: Record<SharePlatform, string> = {
  android: `<a href="${playStoreUrl}">Buka Google Play</a>`,
  ios: `<a href="${appStoreUrl}">Buka App Store</a>`,
  other: `<a href="${playStoreUrl}">Buka Google Play</a>\n    <a href="${appStoreUrl}">Buka App Store</a>`,
};

const sharePage = (platform: SharePlatform) => `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Bani Asrori Apps</title>
  <meta name="description" content="${shareDescription}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="Bani Asrori">
  <meta property="og:description" content="${shareDescription}">
  <meta property="og:url" content="${shareOrigin}/${appSharePath}">
  <meta property="og:image" content="${shareOrigin}/${sharePreviewPath}">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="256">
  <meta property="og:image:height" content="256">
  <meta property="og:image:alt" content="Ikon aplikasi Silsilah">
  <style>
    body { margin: 0; padding: 2rem 1rem; font: 1rem/1.5 system-ui, sans-serif; color: #173d31; background: #f4f8f5; }
    main { max-width: 32rem; margin: 10vh auto 0; }
    a { display: inline-block; margin: 0 0.5rem 0.5rem 0; padding: 0.75rem 1rem; border-radius: 0.5rem; color: white; background: #173d31; }
  </style>
</head>
<body>
  <main>
    <h1>Bani Asrori</h1>
    <p>${shareDescription}</p>
    ${storeLinks[platform]}
  </main>
  ${shareRedirectScripts[platform] ? `<script>${shareRedirectScripts[platform]}</script>` : ''}
</body>
</html>`;

@Controller()
export class AppShareController {
  @Get(appSharePath)
  @PublicShareRoute(true)
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/html; charset=utf-8')
  share(
    @Headers('user-agent') userAgent: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.vary('User-Agent');
    return sharePage(sharePlatform(userAgent));
  }

  @Get(sharePreviewPath)
  @PublicShareRoute(true)
  @Header('Cache-Control', 'public, max-age=3600')
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  sharePreview() {
    return new StreamableFile(
      createReadStream(join(__dirname, 'assets/share-preview.png')),
      {
        type: 'image/png',
      },
    );
  }

  @Get(assetLinksPath)
  @PublicShareRoute(true)
  @Header('Content-Type', 'application/json')
  assetLinks() {
    const fingerprints = (
      process.env.ANDROID_APP_LINK_SHA256_FINGERPRINTS ?? ''
    )
      .split(',')
      .map((value) => value.trim().toUpperCase());
    if (fingerprints.some((value) => !fingerprintPattern.test(value))) {
      throw new ServiceUnavailableException(
        'Android App Links signing fingerprints are not configured.',
      );
    }

    return [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: androidPackage,
          sha256_cert_fingerprints: [...new Set(fingerprints)],
        },
      },
    ];
  }

  @Get(appleAppSiteAssociationPath)
  @PublicShareRoute(true)
  @Header('Content-Type', 'application/json')
  appleAppSiteAssociation() {
    const teamId = (process.env.IOS_APP_LINK_TEAM_ID ?? '').trim();
    if (!appleTeamIdPattern.test(teamId)) {
      throw new ServiceUnavailableException(
        'iOS Universal Links team ID is not configured.',
      );
    }

    return {
      applinks: {
        details: [
          {
            appIDs: [`${teamId}.${iosBundleId}`],
            components: [{ '/': `/${appSharePath}` }],
          },
        ],
      },
    };
  }
}
