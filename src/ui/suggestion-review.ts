import { acceptAllCritiqueSuggestions, acceptCritiqueSuggestion, dismissCritiqueSuggestion, type CritiqueState } from '../core/schema';
import type { BoardSelection } from '../canvas/Stage';

type ReviewAction = { type: 'accept' | 'dismiss'; id: string } | { type: 'accept-all' | 'clear' };

export function reviewSuggestions(critique: CritiqueState, action: ReviewAction): {
  critique: CritiqueState;
  selection?: BoardSelection;
} {
  switch (action.type) {
    case 'accept': {
      const result = acceptCritiqueSuggestion(critique, action.id);
      return { critique: result.critique, selection: result.acceptedItem && { kind: 'item', id: result.acceptedItem.id } };
    }
    case 'accept-all': {
      const result = acceptAllCritiqueSuggestions(critique);
      const first = result.acceptedItems[0];
      return { critique: result.critique, selection: first && { kind: 'item', id: first.id } };
    }
    case 'dismiss':
      return { critique: dismissCritiqueSuggestion(critique, action.id) };
    case 'clear': {
      if (!critique.suggestions?.length) return { critique };
      const { suggestions: _pending, ...remaining } = critique;
      return { critique: remaining };
    }
  }
}
