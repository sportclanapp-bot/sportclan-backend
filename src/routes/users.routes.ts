import { Router } from 'express';
import { guardIdParams } from '../middleware/uuidParams.middleware';
import { getUserHonours } from '../controllers/honours.controller';
import {
  getMe,
  getUserById,
  getUserCard,
  updateMe,
  updateAccountTypes,
  updateMySports,
  followUser,
  unfollowUser,
  getFollowers,
  getFollowing,
  blockUser,
  unblockUser,
  getBlockedUsers,
  getProfileCompleteness,
  discoverPlayers,
  getSportProfile,
  updateSportProfile,
  getActivityHeatmap,
  getRival,
  getRatingHistory,
  getChessRatings,
  getReviews,
  submitReview,
  deleteReview,
  checkIn,
  heartbeat,
} from '../controllers/users.controller';
import { getSeasonRecap } from '../controllers/features.controller';
import { getMyDobRequest, requestDobChange, cancelMyDobRequest } from '../controllers/dobChange.controller';
import { getUserInsights } from '../controllers/insights.controller';
import { getAdvancedStats } from '../controllers/advancedStats.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { registerSigningKey } from '../controllers/qrHandoff.controller';

const router = Router();
// SC-397: 400 on a malformed id instead of letting it reach Postgres and 500.
guardIdParams(router);

// Self routes — must be declared before /:id so they don't get captured.
// SC-432 · register this phone's PUBLIC signing key while it still has signal,
// so its offline QR handoffs can be verified later.
router.post('/me/signing-key', authenticateToken, registerSigningKey);

router.get('/me', authenticateToken, getMe);
// SEC-W-3 root fix (Dipak, 14 Dec 2026): after the first 7 days a date-of-birth change is a request an admin approves
router.get('/me/dob-request', authenticateToken, getMyDobRequest);
router.post('/me/dob-request', authenticateToken, requestDobChange);
router.delete('/me/dob-request', authenticateToken, cancelMyDobRequest);
router.patch('/me', authenticateToken, updateMe);
router.patch('/me/sports', authenticateToken, updateMySports);
router.patch('/me/account-types', authenticateToken, updateAccountTypes);
router.post('/me/check-in', authenticateToken, checkIn);
router.post('/me/heartbeat', authenticateToken, heartbeat); // SC-344 presence ping
router.get('/me/blocked', authenticateToken, getBlockedUsers);
router.get('/me/profile-completeness', authenticateToken, getProfileCompleteness);
// SC-275: Advanced Stats (PREMIUM-gated inside the handler). Additive only —
// this is the sole new fence; no existing read is gated.
router.get('/me/advanced-stats', authenticateToken, getAdvancedStats);
// SC-325: a premium viewer can scout ANOTHER player's advanced stats. Registered
// AFTER /me/advanced-stats so the literal 'me' wins; the gate is on the VIEWER.
router.get('/:id/advanced-stats', authenticateToken, getAdvancedStats);
router.get('/discover', authenticateToken, discoverPlayers);

router.get('/:id', authenticateToken, getUserById); // audit #7: sign-in only
router.get('/:id/card', authenticateToken, getUserCard); // item 31: a chat header's name, photo and online dot
router.get('/:id/followers', authenticateToken, getFollowers); // audit #7
router.get('/:id/following', authenticateToken, getFollowing); // audit #7
router.get('/:id/sport-profile/:sportId', authenticateToken, getSportProfile);
router.patch('/:id/sport-profile/:sportId', authenticateToken, updateSportProfile);
router.get('/:id/activity-heatmap', authenticateToken, getActivityHeatmap);
router.get('/:id/rating-history', authenticateToken, getRatingHistory);
router.get('/:id/chess-ratings', authenticateToken, getChessRatings); // BUILD 3.71
router.get('/:id/rival', authenticateToken, getRival);
router.get('/:id/season-recap', authenticateToken, getSeasonRecap);
router.get('/:id/insights', authenticateToken, getUserInsights);

router.get('/:id/reviews', authenticateToken, getReviews); // audit #7
router.get('/:id/honours', authenticateToken, getUserHonours); // Q51
router.post('/:id/reviews', authenticateToken, submitReview);
router.delete('/:id/reviews', authenticateToken, deleteReview);

router.post('/:id/follow', authenticateToken, followUser);
router.delete('/:id/follow', authenticateToken, unfollowUser);

router.post('/:id/block', authenticateToken, blockUser);
router.delete('/:id/block', authenticateToken, unblockUser);

export default router;
