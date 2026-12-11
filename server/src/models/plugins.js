// Shapes documents for the API: `id` instead of `_id`, no `__v`.
export function toClient(schema, extra) {
  schema.set('toJSON', {
    virtuals: true,
    versionKey: false,
    transform(doc, ret) {
      ret.id = String(ret._id);
      delete ret._id;
      if (extra) extra(ret, doc);
      return ret;
    },
  });
}
