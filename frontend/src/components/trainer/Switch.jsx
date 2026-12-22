/**
 * An on/off switch for the workspace, iOS-style. Name it with `label`, or
 * with `labelledBy` when the words beside it already say what it is.
 */
export default function Switch({ on, onChange, label, labelledBy, disabled, busy }) {
  return (
    <button type="button" role="switch" aria-checked={!!on} aria-label={label} aria-labelledby={labelledBy}
      disabled={disabled || busy} aria-busy={busy || undefined}
      onClick={(e) => { e.stopPropagation(); onChange(!on); }} className="ws-switch" data-on={!!on} />
  );
}
