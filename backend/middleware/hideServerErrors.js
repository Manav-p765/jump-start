// Controllers answer unexpected failures with 500 + err.message, which can
// expose database or gateway internals. Log the real reason here and send
// the client a generic one.
const GENERIC = "Something went wrong. Please try again.";

export const hideServerErrors = (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 500 && body?.success === false) {
      // originalUrl may carry a query string; log the path only.
      const path = String(req.originalUrl || "").split("?")[0];
      console.error(`[500] ${req.method} ${path}:`, body.msg || body.message);
      return json({ ...body, msg: GENERIC, message: GENERIC });
    }
    return json(body);
  };
  next();
};
