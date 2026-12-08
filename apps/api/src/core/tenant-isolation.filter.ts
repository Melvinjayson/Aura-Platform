import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { TenantIsolationError } from '@aura/domain';

/**
 * A cross-tenant read is indistinguishable from a missing resource to the caller: same 404,
 * same body. Returning 500 leaked that the row existed and made an isolation failure look
 * like an outage, so clients could retry it forever.
 */
@Catch(TenantIsolationError)
export class TenantIsolationFilter implements ExceptionFilter {
  catch(_exception: TenantIsolationError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    response.status(HttpStatus.NOT_FOUND).json({
      statusCode: HttpStatus.NOT_FOUND,
      message: 'Not found',
    });
  }
}
