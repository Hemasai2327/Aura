import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Injectable,
  PayloadTooLargeException,
  PipeTransform,
} from "@nestjs/common";
import { SchemaValidationError } from "@aura/contracts";

interface HttpResponseLike {
  status(code: number): { json(body: unknown): void };
}

@Injectable()
export class SchemaValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly parser: (input: unknown) => T) {}

  transform(value: unknown): T {
    try {
      return this.parser(value);
    } catch (err) {
      if (err instanceof SchemaValidationError) {
        if (err.statusCode === 413) {
          throw new PayloadTooLargeException({
            statusCode: 413,
            error: "Payload Too Large",
            message: err.message,
            issues: err.issues,
          });
        }
        throw new BadRequestException({
          statusCode: 400,
          error: "Bad Request",
          message: err.message,
          issues: err.issues,
        });
      }
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: "Invalid request payload.",
      });
    }
  }
}

@Catch()
export class SanitizedExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    if (typeof host.getType === "function" && host.getType() !== "http") {
      throw exception;
    }

    const ctx = host.switchToHttp();
    const response = ctx.getResponse<HttpResponseLike>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === "object" && body !== null) {
        const record = body as Record<string, unknown>;
        response.status(status).json({
          statusCode: status,
          error: typeof record.error === "string" ? record.error : HttpStatus[status] ?? "Error",
          message: typeof record.message === "string" ? record.message : "Request failed.",
          ...(Array.isArray(record.issues) ? { issues: record.issues } : {}),
          ...(typeof record.retryAfterSeconds === "number"
            ? { retryAfterSeconds: record.retryAfterSeconds }
            : {}),
        });
        return;
      }
      response.status(status).json({
        statusCode: status,
        error: HttpStatus[status] ?? "Error",
        message: typeof body === "string" ? body : "Request failed.",
      });
      return;
    }

    if (exception instanceof SchemaValidationError) {
      const status = exception.statusCode;
      response.status(status).json({
        statusCode: status,
        error: status === 413 ? "Payload Too Large" : "Bad Request",
        message: exception.message,
        issues: exception.issues,
      });
      return;
    }

    if (typeof exception === "object" && exception !== null) {
      const errRecord = exception as Record<string, unknown>;
      const rawStatus =
        typeof errRecord.status === "number"
          ? errRecord.status
          : typeof errRecord.statusCode === "number"
            ? errRecord.statusCode
            : undefined;

      if (rawStatus === 413 || errRecord.type === "entity.too.large") {
        response.status(HttpStatus.PAYLOAD_TOO_LARGE).json({
          statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
          error: "Payload Too Large",
          message: "Request body exceeds maximum allowed size.",
        });
        return;
      }

      if (rawStatus === 400 || errRecord.type === "entity.parse.failed") {
        response.status(HttpStatus.BAD_REQUEST).json({
          statusCode: HttpStatus.BAD_REQUEST,
          error: "Bad Request",
          message: "Malformed request payload.",
        });
        return;
      }
    }

    // Never expose internal error messages or stack traces
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: "Internal Server Error",
      message: "An unexpected error occurred.",
    });
  }
}
