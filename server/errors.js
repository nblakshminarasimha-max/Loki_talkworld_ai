/** An error that becomes a JSON answer: { error: { code, message } } with this HTTP status. */
export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
