export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/** Last middleware: client errors keep their message (and per-field messages); server errors stay generic. */
export function errorHandler(log = console) {
  return (err, _req, res, _next) => {
    const status = err.status ?? err.statusCode ?? 500;
    if (status >= 500) log.error(err);
    res.status(status).json({
      error: status >= 500 ? 'internal error' : err.message,
      ...(status < 500 && err.fields && Object.keys(err.fields).length ? { fields: err.fields } : {}),
    });
  };
}
