import { Router } from 'express';
import { PipelineDeps } from '../lineup/pipeline';
import { DetailFinder, defaultFinders } from './details';
import {
  createEventRouteContext,
  type DetailsManualRescueEvent,
  buildManualRescueEvent,
  eventSeriesSlug,
  type ResearchActor,
  type EventsRunner,
  tourNightsNote,
} from './routes/shared';
import { registerActivityAndExportRoutes } from './routes/activityAndExport';
import { registerCrudRoutes } from './routes/crud';
import { registerDetailsRoutes } from './routes/details';
import { registerSetsAndLineupRoutes } from './routes/setsAndLineup';

export type { DetailsManualRescueEvent, ResearchActor, EventsRunner };
export { buildManualRescueEvent, eventSeriesSlug, tourNightsNote };

// /api/events: your event log. Stage 1 is capture plus details research;
// stage 2 starts a lineup lookup from a saved event.
export function eventsRouter(deps: PipelineDeps, runner: EventsRunner, finders: DetailFinder[] = defaultFinders()): Router {
  const router = Router();
  const ctx = createEventRouteContext(deps, runner, finders);

  // Register static paths (/events/deleted, /events/poll) before parameterized /events/:id routes.
  registerActivityAndExportRoutes(router, ctx);
  registerCrudRoutes(router, ctx);
  registerDetailsRoutes(router, ctx);
  registerSetsAndLineupRoutes(router, ctx);

  return router;
}
