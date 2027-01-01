import {
  Award,
  BarChart3,
  CalendarDays,
  Compass,
  FolderCog,
  Grid3x3,
  History,
  House,
  Image,
  Library,
  Link2,
  ListOrdered,
  LucideIcon,
  Map as MapIcon,
  Mic2,
  Music2,
  Share2,
  Sparkles,
  Table2,
  Ticket,
  Waves,
} from 'lucide-react';
import type { Page, Section } from '../services/nav';

// One icon per page and per section, used the same on Home cards, subtabs and
// the Menu, so a page looks the same wherever you meet it.
export const PAGE_ICON: Record<Page, LucideIcon> = {
  home: House,
  summary: Ticket,
  table: Table2,
  manage: FolderCog,
  log: History,
  stats: BarChart3,
  agenda: ListOrdered,
  month: CalendarDays,
  heatmap: Grid3x3,
  river: Waves,
  map: MapIcon,
  artists: Mic2,
  genres: Music2,
  poster: Sparkles,
  'event-card': Image,
  'year-genres': Music2,
  'most-seen': Award,
  'public-link': Link2,
};

export const SECTION_ICON: Record<Section, LucideIcon> = {
  library: Library,
  explore: Compass,
  share: Share2,
};
