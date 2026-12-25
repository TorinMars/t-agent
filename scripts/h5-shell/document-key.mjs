// A key for an iframe drawn from `srcDoc`: a new element for every document, because a `srcdoc` replaced in place is a navigation, which adds an entry to the
// tab's history, and back.mjs's history.go would then travel through the frame's entries instead of the page's own ("Sandbox" in docs/design/prototypes.md).
import { useMemo } from 'react';

let sequence = 0;
export function useDocumentKey(srcDoc) {
  return useMemo(() => { sequence += 1; return sequence; }, [srcDoc]);
}
