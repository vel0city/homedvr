import { asyncRouter } from './async-router.js';
import { getArtwork } from '../artwork.js';

const router = asyncRouter();

router.get('/:title', async (req, res) => {
  const url = await getArtwork(req.params.title);
  res.json({ url });
});

export default router;
