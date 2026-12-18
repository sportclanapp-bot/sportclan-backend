import { Router } from 'express';
import { guardIdParams } from '../middleware/uuidParams.middleware';
import {
  listPosts, getPost, createPost, updatePost, deletePost, closePost,
  likePost, unlikePost, checkLiked, votePoll,
  listComments, createComment, deleteComment, reactToComment,
  reportContent, getMyPostCount, searchMentions, getSportStoryCounts,
} from '../controllers/community.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { refuseLimitedMinor } from '../utils/parentalConsent'; // PD-5

const router = Router();
// SC-397: 400 on a malformed id instead of letting it reach Postgres and 500.
guardIdParams(router);

// Posts
router.get('/posts', authenticateToken, listPosts);
router.get('/posts/my-count', authenticateToken, getMyPostCount);
router.get('/sport-story-counts', authenticateToken, getSportStoryCounts);
router.get('/posts/:id', authenticateToken, getPost); // audit #7: sign-in only (no public score page)
router.post('/posts', authenticateToken, refuseLimitedMinor, createPost);
router.patch('/posts/:id', authenticateToken, updatePost);
router.delete('/posts/:id', authenticateToken, deletePost);
router.post('/posts/:id/close', authenticateToken, closePost);

// Likes
router.post('/posts/:id/like', authenticateToken, likePost);
router.delete('/posts/:id/like', authenticateToken, unlikePost);
router.get('/posts/:id/liked', authenticateToken, checkLiked);
router.post('/posts/:id/vote', authenticateToken, votePoll);

// Comments
router.get('/posts/:id/comments', authenticateToken, listComments); // audit #7
router.post('/posts/:id/comments', authenticateToken, refuseLimitedMinor, createComment);
router.delete('/comments/:commentId', authenticateToken, deleteComment);
router.post('/comments/:commentId/react', authenticateToken, reactToComment);

// Reports
router.post('/report', authenticateToken, reportContent);

// Mentions
router.get('/mentions', authenticateToken, searchMentions);

export default router;
