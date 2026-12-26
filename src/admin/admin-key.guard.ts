import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

const hash = (value: string) => createHash('sha256').update(value).digest();

/** Only the owner of the admin key may use the admin routes. Without a key they are off. */
@Injectable()
export class AdminKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = process.env.ADMIN_KEY?.trim();
    if (!expected) {
      throw new ServiceUnavailableException('Admin belum diaktifkan di server.');
    }
    const request = context.switchToHttp().getRequest<Request>();
    const supplied = request.header('x-admin-key') ?? '';
    if (!timingSafeEqual(hash(supplied), hash(expected))) {
      throw new UnauthorizedException('Kunci admin tidak valid.');
    }
    return true;
  }
}
