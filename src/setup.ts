import { INestApplication, RequestMethod, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { appSharePath, assetLinksPath, sharePreviewPath, shareRedirectScriptHashes } from './app-share.controller';

export function setupApp(app: INestApplication, corsOrigins: string[] = []) {
  app.setGlobalPrefix('api/v1', {
    exclude: [appSharePath, assetLinksPath, sharePreviewPath].map(path => ({ path, method: RequestMethod.GET })),
  });
  app.use(helmet());
  app.use(`/${appSharePath}`, helmet.contentSecurityPolicy({
    directives: { scriptSrc: ["'self'", ...shareRedirectScriptHashes] },
  }));
  app.enableCors({ origin: corsOrigins.length ? corsOrigins : false, methods: ['GET', 'POST'] });
  app.useGlobalPipes(new ValidationPipe({
    transform: true, whitelist: true, forbidNonWhitelisted: true,
  }));
  app.enableShutdownHooks();
}
