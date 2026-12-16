import { resource, send } from '../../lib/http';
import type { Proposal, ReviewsData } from './types';

/** `sha` pins the request to the head commit shown in the card, so a newer push is never merged unseen. */
type Pinned = { sha?: string };

export const reviewsApi = {
  list: resource<ReviewsData>('/api/reviews'),
  decide: (id: string, body: Pinned & { decision: string; comment?: string }) =>
    send<Proposal>('POST', `/api/reviews/${encodeURIComponent(id)}/decision`, body),
  act: (id: string, body: Pinned & { action: string }) =>
    send<Proposal>('POST', `/api/reviews/${encodeURIComponent(id)}/action`, body),
};
