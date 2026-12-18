import { Router } from 'express';
import { guardIdParams } from '../middleware/uuidParams.middleware';
import {
  getStats,
  otpDiagnostics,
  getReports,
  resolveReport,
  broadcastAnnouncement,
  adminListUsers,
  adminUpdateUser,
  adminListFeedback,
  adminUpdateFeedback,
  adminUpdateTeam,
  adminRemoveTeam,
  adminRestoreTeam,
} from '../controllers/admin.controller';
import { adminListDobRequests, adminDecideDobRequest } from '../controllers/dobChange.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { requireAdmin } from '../middleware/admin.middleware';

const router = Router();
// SC-397: 400 on a malformed id instead of letting it reach Postgres and 500.
guardIdParams(router);

// All admin routes require authentication AND admin gating
router.use(authenticateToken);
router.use(requireAdmin);

router.get('/stats', getStats);
router.get('/otp-diagnostics', otpDiagnostics);
router.get('/reports', getReports);
router.patch('/reports/:id', resolveReport);
router.post('/broadcast', broadcastAnnouncement);
router.get('/users', adminListUsers);
router.patch('/users/:id', adminUpdateUser);
// Decision 10: Admin › Feedback.
router.get('/feedback', adminListFeedback);
router.patch('/feedback/:id', adminUpdateFeedback);
// N-RWG2-9: rename a team / clear its logo, remove it (soft), restore it.
router.patch('/teams/:id', adminUpdateTeam);
router.delete('/teams/:id', adminRemoveTeam);
router.post('/teams/:id/restore', adminRestoreTeam);
// SEC-W-3 root fix (Dipak, 14 Dec 2026): date-of-birth change requests (after a person's first 7 days)
router.get('/dob-requests', adminListDobRequests);
router.post('/dob-requests/:id/:action', adminDecideDobRequest);

export default router;
