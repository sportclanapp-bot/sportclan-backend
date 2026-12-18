/** PD-5 · parent approval for under-18 users (controllers/parentalConsent.controller.ts). */
import { Router } from 'express';
import { guardIdParams } from '../middleware/uuidParams.middleware';
import { authenticateToken } from '../middleware/auth.middleware';
import {
  getMyParentalState, requestParentApproval, listMyChildren, approveChild, withdrawChild, confirmAdult,
} from '../controllers/parentalConsent.controller';

const router = Router();
guardIdParams(router);
router.use(authenticateToken);
router.get('/me', getMyParentalState);
router.post('/request', requestParentApproval);
router.post('/adult', confirmAdult); // re-audit round 8 N3
router.get('/children', listMyChildren);
router.post('/children/:childId/approve', approveChild);
router.post('/children/:childId/withdraw', withdrawChild);

export default router;
