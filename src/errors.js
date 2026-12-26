// Every failure in the API has the same shape:
// { "error": { "code", "message", "details", "request_id" } }
export class AppError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const codeByStatus = {
  400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE', 429: 'RATE_LIMITED',
};

const body = (request, code, message, details = null) => ({
  error: { code, message, details, request_id: request.id },
});

export function registerErrorHandling(app) {
  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send(body(request, 'NOT_FOUND', 'Route not found')));

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.status).send(body(request, err.code, err.message, err.details));
    }
    if (err.validation) {
      const details = err.validation.map((v) => ({
        field: `${err.validationContext}${v.instancePath}`, problem: v.message,
      }));
      return reply.code(400).send(body(request, 'VALIDATION_ERROR', 'Invalid request', details));
    }
    if (err.statusCode >= 400 && err.statusCode < 500) {
      const code = codeByStatus[err.statusCode] ?? 'REQUEST_ERROR';
      return reply.code(err.statusCode).send(body(request, code, err.message));
    }
    // Unknown error: log the real cause, never show it to the client.
    request.log.error(err);
    return reply.code(500).send(body(request, 'INTERNAL_ERROR', 'Something went wrong'));
  });
}
