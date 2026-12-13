/** Told once the code changed under the view. A fixed corner note, so the page never jumps. */
export function StaleToast({ onRefresh }: { onRefresh: () => void }) {
  return (
    <div className="stale-toast" role="status">
      <span>Your code changed since this view.</span>
      <button type="button" className="btn" onClick={onRefresh}>
        Refresh
      </button>
    </div>
  );
}
