/**
 * Phase 5 security S-10: a venue's cover photo (POST /venues, PATCH /venues/:id) took any https link, so a venue
 * page could load a picture from any server on every viewer's phone (their IP to that server; a picture that changes
 * after anyone looked). It must be one uploaded to our storage, as every other picture is (SC-147).
 */
jest.mock('../utils/supabase', () => ({ supabase: {} }));
jest.mock('../utils/sportId', () => ({ resolveSportId: async () => undefined }));
// eslint-disable-next-line import/first
import { venueDetails } from '../controllers/venues.controller';

test('a picture on any other server is refused', async () => {
  expect(await venueDetails({ image_url: 'https://tracker.example.com/pixel.jpg' })).toEqual({ error: 'The cover photo link is not valid.' });
});

test('an uploaded picture is kept', async () => {
  const saved = process.env.R2_PUBLIC_BASE_URL;
  process.env.R2_PUBLIC_BASE_URL = 'https://media.sportclan.example';
  try {
    expect(await venueDetails({ image_url: 'https://media.sportclan.example/profile-photos/u/p.v2.jpg' }))
      .toEqual({ fields: { image_url: 'https://media.sportclan.example/profile-photos/u/p.v2.jpg' } });
  } finally {
    if (saved === undefined) delete process.env.R2_PUBLIC_BASE_URL; else process.env.R2_PUBLIC_BASE_URL = saved;
  }
});
