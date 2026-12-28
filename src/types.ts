export type HandoverPriority = 'act' | 'pending' | 'fyi';

export type HandoverItemState =
  | 'still_open'
  | 'newly_resolved'
  | 'new_tonight'
  | 'resolved_earlier';

export interface HotelInfo {
  id: string;
  name: string;
  timezone: string;
  rooms?: number;
}

export interface RawEvent {
  id: string;
  timestamp: string;
  type?: string | null;
  room?: string | null;
  guest?: string | null;
  description: string;
  status?: string | null;
  [key: string]: unknown;
}

export interface HandoverRequest {
  hotel: HotelInfo;
  events: RawEvent[];
  proseText: string;
  morningDate: string;
}

export interface NormalizedEvent {
  id: string;
  timestamp: string;
  timestampMs: number;
  shiftBucket: 'current_shift' | 'prior_history';
  type: string | null;
  room: string | null;
  guest: string | null;
  description: string;
  status: string | null;
}

export interface ProseExcerpt {
  id: string;
  text: string;
  sectionContext: string | null;
}

export interface SourceEntry {
  kind: 'event' | 'prose';
  text: string;
  timestamp?: string;
  type?: string | null;
  room?: string | null;
  guest?: string | null;
  status?: string | null;
  sectionContext?: string | null;
}

export interface HandoverItem {
  text: string;
  priority: HandoverPriority;
  state: HandoverItemState;
  refs: string[];
}

export interface HandoverResponse {
  morningDate: string;
  hotel?: {
    id: string;
    name: string;
    timezone: string;
  };
  cutoff?: string;
  items: HandoverItem[];
  sources: Record<string, SourceEntry>;
  warnings: string[];
}

export interface ModelHandoverOutput {
  items: HandoverItem[];
  warnings: string[];
}

export interface HandoverModelClient {
  generateHandover(input: {
    hotel: HotelInfo;
    morningDate: string;
    cutoffIso: string;
    previousCutoffIso: string;
    events: NormalizedEvent[];
    proseExcerpts: ProseExcerpt[];
  }): Promise<ModelHandoverOutput>;
}
