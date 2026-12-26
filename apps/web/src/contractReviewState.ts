/** Manifest and section responses share one pane, while full reports and history load independently. */
export function createReviewRequests() {
  const versions = { history: 0, full: 0, parts: 0 };
  let selectedId: string | undefined;
  return {
    get selectedId() { return selectedId; },
    select(id: string | undefined) {
      if (selectedId === id) return false;
      selectedId = id;
      versions.full++;
      versions.parts++;
      return true;
    },
    begin(pane: keyof typeof versions, id?: string) {
      const version = ++versions[pane];
      return () => versions[pane] === version && (pane === 'history' || selectedId === id);
    }
  };
}
