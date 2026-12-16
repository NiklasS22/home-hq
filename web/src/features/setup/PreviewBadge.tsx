/** Marks development preview data, shown while the server has no integrations API yet. */
export function PreviewBadge() {
  return (
    <span className="chip chip-warn" title="The server doesn't have the integrations API yet. This is example data, kept only in this browser tab.">
      Preview data
    </span>
  );
}
