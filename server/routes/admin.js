// =============================================================================
//  routes/admin.js — sign-in, sign-out, change password, "am I signed in?"
// =============================================================================
import { Router } from 'express';
import { isAdmin, login, logout, changePassword } from '../services/admin.js';

export const adminRouter = Router();
adminRouter.get('/me', (req, res) => res.json({ admin: isAdmin(req) }));
adminRouter.post('/login', login);
adminRouter.post('/logout', logout);
adminRouter.post('/password', changePassword); // admin-only via guardWrites
