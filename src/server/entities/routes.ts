import { Router } from 'express';
import { PipelineDeps } from '../lineup/pipeline';
import { defaultFinders, DetailFinder } from '../events/details';
import { isOwner } from './canonicalManage';
import { currentMember } from '../auth/requestScope';
import { brandsRouter } from '../brands/routes';
import { createEntityRouteContext } from './routes/shared';
import { registerPersonalEntityRoutes } from './routes/personalEntities';
import { registerEditionRoutes } from './routes/editions';
import { registerSeriesAndBrandRoutes } from './routes/seriesAndBrands';
import { registerArtistAndCleanupRoutes } from './routes/artistsAndCleanup';
import { registerVenueAndPlaceRoutes } from './routes/venuesAndPlaces';

// /api/entities: the records behind your events' names (0014).
export function entitiesRouter(deps: PipelineDeps, finders: DetailFinder[] = defaultFinders()): Router {
  const router = Router();
  const ctx = createEntityRouteContext(deps, finders);

  registerPersonalEntityRoutes(router, ctx);
  registerEditionRoutes(router, ctx);
  registerSeriesAndBrandRoutes(router, ctx);
  registerArtistAndCleanupRoutes(router, ctx);
  registerVenueAndPlaceRoutes(router, ctx);

  // Brands under organizations (Global Editions). Owner only.
  router.use(brandsRouter({ isOwner: () => isOwner(currentMember()) }));
  return router;
}
