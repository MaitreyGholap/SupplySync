import { HttpError } from './error.js';

export const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue.path.length ? `${issue.path.join('.')}: ` : '';
    return next(new HttpError(400, `${where}${issue.message}`));
  }
  req.body = result.data;
  return next();
};
