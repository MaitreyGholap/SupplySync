import mongoose from 'mongoose';
import { toClient } from './plugins.js';

export const ROLES = ['admin', 'manager', 'viewer'];

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ROLES, default: 'viewer' },
  },
  { timestamps: true },
);

userSchema.virtual('avatar').get(function avatar() {
  return this.name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
});

toClient(userSchema, (ret) => {
  delete ret.passwordHash;
});

export default mongoose.model('User', userSchema);
