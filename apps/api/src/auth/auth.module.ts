import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { env } from '../config/env';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { ScopeService } from '../supervisors/scope.service';
import { TokenService } from './token.service';
import { TraccarSsoService } from './traccar-sso.service';

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({ secret: env().JWT_ACCESS_SECRET, signOptions: { algorithm: 'HS256', issuer: 'controlflota' }, verifyOptions: { issuer: 'controlflota' } }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, TokenService, TraccarSsoService, ScopeService, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [AuthService, TokenService, ScopeService],
})
export class AuthModule {}
